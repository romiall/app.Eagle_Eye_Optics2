<?php

namespace App\Domain\Scheduling;

use App\Application\Locking\TransactionLocks;
use App\Application\TransactionRunner;
use App\Domain\Access\AuditRecorder;
use App\Domain\Access\EffectivePermissions;
use App\Domain\Shared\BusinessError;
use App\Domain\Shared\Ulid;
use App\Models\User;
use App\Support\Integrations\GoogleCalendar\GoogleOAuthClientFactory;
use App\Support\Integrations\IntegrationCrypto;
use App\Support\Integrations\IntegrationMode;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use stdClass;
use Throwable;

/**
 * Connexion OAuth 2.0 en un clic entre l'agenda du cabinet et un compte Google Agenda personnel :
 * - génère l'URL d'autorisation Google (Authorization Code + PKCE S256 + `state` à usage unique) ;
 * - échange le code hors transaction, chiffre les jetons via `IntegrationCrypto` (libsodium) ;
 * - lie automatiquement les ressources actives du cabinet à l'agenda Google choisi (`primary` par défaut) ;
 * - lance une synchronisation initiale immédiate ;
 * - permet le changement d'agenda cible et la déconnexion propre avec révocation du jeton.
 */
final class GoogleCalendarConnection
{
    private const STATE_CACHE_PREFIX = 'eeo:google_oauth_state:';

    private const STATE_TTL_MINUTES = 10;

    public function __construct(
        private readonly TransactionRunner $transactions,
        private readonly GoogleOAuthClientFactory $oauthClients,
        private readonly CalendarReconciliation $reconciliation,
        private readonly IntegrationCrypto $crypto,
        private readonly IntegrationMode $mode,
        private readonly AuditRecorder $audit,
        private readonly EffectivePermissions $permissions,
    ) {}

    /**
     * État synthétique de la connexion Google Agenda du cabinet (sans aucun secret ni jeton).
     *
     * @return array<string, mixed>
     */
    public function status(string $clinicId): array
    {
        $mode = $this->mode->mode();
        $oauthConfigured = false;
        $redirectUri = rtrim((string) config('app.url', ''), '/').'/api/v1/integrations/google/oauth/callback';

        if (! $this->mode->isDisabled()) {
            $oauthClient = $this->oauthClients->make();
            $oauthConfigured = $oauthClient->isConfigured();
            $redirectUri = $oauthClient->redirectUri();
        }

        $account = DB::table('integration_accounts')
            ->where('clinic_id', $clinicId)
            ->where('provider', 'GOOGLE')
            ->whereIn('status', IntegrationMode::OPERATIONAL_STATUSES)
            ->orderByRaw("CASE status WHEN 'ACTIVE' THEN 0 ELSE 1 END")
            ->orderByDesc('updated_at')
            ->orderBy('id')
            ->first();

        $activeResourcesCount = (int) DB::table('scheduling_resources')
            ->where('clinic_id', $clinicId)
            ->where('active', true)
            ->count();

        $resourceNames = DB::table('scheduling_resources')
            ->where('clinic_id', $clinicId)
            ->pluck('name', 'id')
            ->all();

        $rawStates = DB::table('calendar_sync_states')
            ->where('clinic_id', $clinicId)
            ->where('status', '<>', 'NOT_CONFIGURED')
            ->orderBy('resource_id')
            ->orderBy('id')
            ->get()
            ->all();

        if ($account !== null) {
            $rawStates = array_values(array_filter(
                $rawStates,
                static fn (stdClass $row): bool => (string) $row->integration_account_id === (string) $account->id,
            ));
        }

        $presentedStates = [];
        $lastSyncAt = null;
        $lastErrorCode = null;
        $hasConflicts = false;

        foreach ($rawStates as $row) {
            $presented = CalendarReconciliation::presentState($row);
            $resId = (string) $row->resource_id;
            $presented['resource_name'] = is_string($resourceNames[$resId] ?? null) ? $resourceNames[$resId] : null;
            $presentedStates[] = $presented;

            foreach ([$presented['last_incremental_sync_at'], $presented['last_full_sync_at']] as $candidate) {
                if (is_string($candidate) && ($lastSyncAt === null || $candidate > $lastSyncAt)) {
                    $lastSyncAt = $candidate;
                }
            }
            if (is_string($presented['last_error_code']) && $presented['last_error_code'] !== '') {
                $lastErrorCode ??= $presented['last_error_code'];
            }
            if ($presented['status'] === 'STALE') {
                $hasConflicts = true;
            }
        }

        $accountView = null;
        if ($account !== null) {
            $publicConfig = $this->decodePublicConfig($account->public_configuration);
            $email = is_string($publicConfig['email'] ?? null) && trim($publicConfig['email']) !== ''
                ? trim($publicConfig['email'])
                : (string) $account->external_account_id;

            $calendarId = is_string($publicConfig['calendar_id'] ?? null) && trim($publicConfig['calendar_id']) !== ''
                ? trim($publicConfig['calendar_id'])
                : ($presentedStates[0]['external_calendar_id'] ?? 'primary');

            $availableCalendars = $this->normalizeCalendars($publicConfig['available_calendars'] ?? null);
            $calendarLabel = is_string($publicConfig['calendar_label'] ?? null) && trim($publicConfig['calendar_label']) !== ''
                ? trim($publicConfig['calendar_label'])
                : $this->calendarSummaryFor($availableCalendars, $calendarId);

            $accountView = [
                'id' => (string) $account->id,
                'email' => $email,
                'display_name' => (string) $account->display_name,
                'status' => (string) $account->status,
                'calendar_id' => $calendarId,
                'calendar_label' => $calendarLabel,
                'available_calendars' => $availableCalendars,
                'auto_sync' => (bool) ($publicConfig['auto_sync'] ?? false),
                'token_expires_at' => is_string($account->token_expires_at) ? SchedulingInput::iso($account->token_expires_at) : null,
                'updated_at' => SchedulingInput::iso((string) $account->updated_at),
            ];
        }

        return [
            'mode' => $mode,
            'oauth_configured' => $oauthConfigured,
            'connected' => $account !== null && $presentedStates !== [],
            'redirect_uri' => $redirectUri,
            'account' => $accountView,
            'linked_resources_count' => count($presentedStates),
            'active_resources_count' => $activeResourcesCount,
            'last_sync_at' => $lastSyncAt,
            'last_error_code' => $lastErrorCode,
            'has_conflicts' => $hasConflicts,
            'states' => $presentedStates,
        ];
    }

    /**
     * Démarre le flux OAuth 2.0 Google : enregistre un `state` aléatoire à usage unique + PKCE
     * dans le cache serveur (TTL 10 min) et renvoie l'URL de redirection vers Google.
     *
     * @return array{authorization_url: string, mode: string}
     */
    public function startOAuth(User $actor, ?string $returnTo = null): array
    {
        $this->mode->assertEnabled();

        $oauthClient = $this->oauthClients->make();
        if (! $oauthClient->isConfigured()) {
            throw new BusinessError(
                'GOOGLE_OAUTH_NOT_CONFIGURED',
                'La connexion Google Agenda n’est pas encore configurée sur le serveur (EEO_GOOGLE_CLIENT_ID et EEO_GOOGLE_CLIENT_SECRET requis).',
                503,
            );
        }

        $safeReturn = $this->sanitizeReturnTo($returnTo);
        $state = bin2hex(random_bytes(32));
        $codeVerifier = rtrim(strtr(base64_encode(random_bytes(48)), '+/', '-_'), '=');
        $codeChallenge = rtrim(strtr(base64_encode(hash('sha256', $codeVerifier, true)), '+/', '-_'), '=');

        Cache::put(
            self::STATE_CACHE_PREFIX.$state,
            [
                'clinic_id' => (string) $actor->clinic_id,
                'user_id' => (string) $actor->getKey(),
                'code_verifier' => $codeVerifier,
                'return_to' => $safeReturn,
                'created_at' => CarbonImmutable::now('UTC')->toIso8601String(),
            ],
            now()->addMinutes(self::STATE_TTL_MINUTES),
        );

        return [
            'authorization_url' => $oauthClient->buildAuthorizationUrl($state, $codeChallenge),
            'mode' => $this->mode->mode(),
        ];
    }

    /**
     * Finalise le retour OAuth 2.0 Google : vérifie le `state` à usage unique, échange le code
     * hors transaction, persiste les jetons chiffrés et relie les ressources actives, puis lance
     * une première synchronisation des rendez-vous.
     *
     * @return array{ok: bool, return_to: string, reason: string|null, email: string|null, synced_appointments: int}
     */
    public function completeOAuthCallback(
        ?string $code,
        ?string $state,
        ?string $googleError,
        string $correlationId,
        ?CarbonImmutable $now = null,
    ): array {
        $trimmedState = is_string($state) ? trim($state) : '';
        if ($trimmedState === '' || preg_match('/^[0-9a-f]{64}$/', $trimmedState) !== 1) {
            return $this->callbackFailure('/agenda', 'invalid_state');
        }

        $cached = Cache::pull(self::STATE_CACHE_PREFIX.$trimmedState);
        if (! is_array($cached)) {
            return $this->callbackFailure('/agenda', 'expired_state');
        }

        $returnTo = $this->sanitizeReturnTo(is_string($cached['return_to'] ?? null) ? $cached['return_to'] : null);
        $clinicId = is_string($cached['clinic_id'] ?? null) ? $cached['clinic_id'] : '';
        $userId = is_string($cached['user_id'] ?? null) ? $cached['user_id'] : '';
        $codeVerifier = is_string($cached['code_verifier'] ?? null) ? $cached['code_verifier'] : '';

        if (is_string($googleError) && trim($googleError) !== '') {
            $reason = strtolower(trim($googleError)) === 'access_denied' ? 'access_denied' : 'oauth_denied';

            return $this->callbackFailure($returnTo, $reason);
        }

        $trimmedCode = is_string($code) ? trim($code) : '';
        if ($trimmedCode === '' || $clinicId === '' || $userId === '' || $codeVerifier === '') {
            return $this->callbackFailure($returnTo, 'missing_code');
        }

        if ($this->mode->isDisabled()) {
            return $this->callbackFailure($returnTo, 'integrations_disabled');
        }

        $actor = User::query()
            ->where('clinic_id', $clinicId)
            ->where('id', $userId)
            ->first();

        if (! $actor instanceof User || ! $actor->active) {
            return $this->callbackFailure($returnTo, 'unauthorized');
        }

        if (! $this->permissions->has($actor, 'integration.manage') && ! $this->permissions->has($actor, 'agenda.write')) {
            return $this->callbackFailure($returnTo, 'unauthorized');
        }

        // Appel fournisseur STRICTEMENT hors de toute transaction (garde OperationRoutesGuardTest).
        $oauthClient = $this->oauthClients->make();
        $exchange = $oauthClient->exchangeCode($trimmedCode, $codeVerifier);
        if (! $exchange['ok'] || ! is_string($exchange['access_token']) || $exchange['access_token'] === '') {
            return $this->callbackFailure($returnTo, 'token_exchange_failed');
        }

        $nowUtc = ($now ?? CarbonImmutable::now('UTC'))->utc();
        $expiresIn = $exchange['expires_in'] ?? 3600;
        $tokenExpiresAt = SchedulingInput::stamp($nowUtc->addSeconds(max(60, $expiresIn)));
        $email = is_string($exchange['email']) && trim($exchange['email']) !== ''
            ? trim($exchange['email'])
            : 'google-calendar@cabinet';
        $googleName = is_string($exchange['name']) && trim($exchange['name']) !== '' ? trim($exchange['name']) : null;
        $calendars = $exchange['calendars'] !== []
            ? $exchange['calendars']
            : [['id' => 'primary', 'summary' => 'Agenda principal', 'primary' => true]];

        $selectedCalendarId = 'primary';
        $selectedCalendarLabel = $this->calendarSummaryFor($calendars, 'primary');

        // Persistance atomique du compte Google chiffré et liaison automatique des ressources actives.
        $persisted = $this->transactions->run(function () use (
            $actor,
            $clinicId,
            $correlationId,
            $nowUtc,
            $tokenExpiresAt,
            $email,
            $googleName,
            $calendars,
            $selectedCalendarId,
            $selectedCalendarLabel,
            $exchange,
        ): array {
            $locks = new TransactionLocks($clinicId);
            $locks->clinic();

            $stamp = SchedulingInput::stamp($nowUtc);

            $existingGoogleAccounts = DB::table('integration_accounts')
                ->where('clinic_id', $clinicId)
                ->where('provider', 'GOOGLE')
                ->orderBy('id')
                ->get()
                ->all();

            $targetAccount = null;
            foreach ($existingGoogleAccounts as $candidate) {
                $locks->integrationAccount((string) $candidate->id);
                if (strtolower((string) $candidate->external_account_id) === strtolower($email)) {
                    $targetAccount = $candidate;
                }
            }
            if ($targetAccount === null && $existingGoogleAccounts !== []) {
                $targetAccount = $existingGoogleAccounts[0];
            }

            // Si Google n'a pas renvoyé un nouveau refresh_token lors d'une reconnexion, conserver l'existant.
            $refreshToken = $exchange['refresh_token'];
            if ($refreshToken === null && $targetAccount !== null && is_string($targetAccount->credentials_ciphertext)) {
                $existingCreds = $this->tryDecryptCredentials($targetAccount->credentials_ciphertext);
                if (is_string($existingCreds['refresh_token'] ?? null) && trim($existingCreds['refresh_token']) !== '') {
                    $refreshToken = trim($existingCreds['refresh_token']);
                }
            }

            $credentialsPayload = [
                'access_token' => $exchange['access_token'],
                'refresh_token' => $refreshToken,
                'scope' => $exchange['scope'],
                'token_type' => 'Bearer',
            ];
            $encrypted = $this->crypto->encryptJson($credentialsPayload);

            $publicConfiguration = [
                'email' => $email,
                'name' => $googleName,
                'calendar_id' => $selectedCalendarId,
                'calendar_label' => $selectedCalendarLabel,
                'available_calendars' => $calendars,
                'connected_via' => 'oauth2',
                'auto_sync' => true,
            ];
            $publicConfigJson = json_encode($publicConfiguration, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);

            if ($targetAccount !== null) {
                $accountId = (string) $targetAccount->id;
                DB::table('integration_accounts')
                    ->where('clinic_id', $clinicId)
                    ->where('id', $accountId)
                    ->update([
                        'external_account_id' => mb_substr($email, 0, 180),
                        'display_name' => mb_substr('Google Agenda ('.$email.')', 0, 180),
                        'credentials_ciphertext' => $encrypted['ciphertext'],
                        'encryption_key_id' => $encrypted['key_id'],
                        'token_expires_at' => $tokenExpiresAt,
                        'status' => 'ACTIVE',
                        'public_configuration' => $publicConfigJson,
                        'configured_by' => (string) $actor->getKey(),
                        'version' => (int) $targetAccount->version + 1,
                        'updated_at' => $stamp,
                    ]);
            } else {
                $accountId = Ulid::generate();
                DB::table('integration_accounts')->insert([
                    'id' => $accountId,
                    'clinic_id' => $clinicId,
                    'provider' => 'GOOGLE',
                    'external_account_id' => mb_substr($email, 0, 180),
                    'display_name' => mb_substr('Google Agenda ('.$email.')', 0, 180),
                    'credentials_ciphertext' => $encrypted['ciphertext'],
                    'encryption_key_id' => $encrypted['key_id'],
                    'token_expires_at' => $tokenExpiresAt,
                    'status' => 'ACTIVE',
                    'public_configuration' => $publicConfigJson,
                    'configured_by' => (string) $actor->getKey(),
                    'version' => 1,
                    'created_at' => $stamp,
                    'updated_at' => $stamp,
                ]);
            }

            // Désactive les éventuels anciens comptes Google du même cabinet pour éviter toute double synchro.
            foreach ($existingGoogleAccounts as $other) {
                if ((string) $other->id === $accountId) {
                    continue;
                }
                DB::table('integration_accounts')
                    ->where('clinic_id', $clinicId)
                    ->where('id', $other->id)
                    ->update([
                        'status' => 'DISABLED',
                        'version' => (int) $other->version + 1,
                        'updated_at' => $stamp,
                    ]);
            }

            $existingStates = DB::table('calendar_sync_states')
                ->where('clinic_id', $clinicId)
                ->orderBy('id')
                ->get()
                ->all();

            /** @var array<string, stdClass> $statesByResource */
            $statesByResource = [];
            foreach ($existingStates as $stateRow) {
                $lockedState = $locks->calendarSyncState((string) $stateRow->id);
                if ($lockedState === null) {
                    continue;
                }
                if ((string) $lockedState->integration_account_id === $accountId) {
                    $statesByResource[(string) $lockedState->resource_id] = $lockedState;
                } else {
                    DB::table('calendar_sync_states')
                        ->where('clinic_id', $clinicId)
                        ->where('id', $lockedState->id)
                        ->update([
                            'status' => 'NOT_CONFIGURED',
                            'sync_token_ciphertext' => null,
                            'token_encryption_key_id' => null,
                            'last_error_code' => null,
                            'version' => (int) $lockedState->version + 1,
                            'updated_at' => $stamp,
                        ]);
                }
            }

            $activeResources = DB::table('scheduling_resources')
                ->where('clinic_id', $clinicId)
                ->where('active', true)
                ->orderBy('id')
                ->get()
                ->all();

            foreach ($activeResources as $resource) {
                $resourceId = (string) $resource->id;
                $existingState = $statesByResource[$resourceId] ?? null;

                if ($existingState !== null) {
                    $calendarChanged = (string) $existingState->external_calendar_id !== $selectedCalendarId;
                    $update = [
                        'external_calendar_id' => $selectedCalendarId,
                        'status' => 'READY',
                        'last_error_code' => null,
                        'version' => (int) $existingState->version + 1,
                        'updated_at' => $stamp,
                    ];
                    if ($calendarChanged) {
                        $update['sync_token_ciphertext'] = null;
                        $update['token_encryption_key_id'] = null;
                        $update['pending_page_token'] = null;
                    }
                    DB::table('calendar_sync_states')
                        ->where('clinic_id', $clinicId)
                        ->where('id', $existingState->id)
                        ->update($update);
                } else {
                    DB::table('calendar_sync_states')->insert([
                        'id' => Ulid::generate(),
                        'clinic_id' => $clinicId,
                        'integration_account_id' => $accountId,
                        'resource_id' => $resourceId,
                        'external_calendar_id' => $selectedCalendarId,
                        'sync_token_ciphertext' => null,
                        'token_encryption_key_id' => null,
                        'pending_page_token' => null,
                        'push_channel_id' => null,
                        'push_resource_id' => null,
                        'push_expires_at' => null,
                        'last_full_sync_at' => null,
                        'last_incremental_sync_at' => null,
                        'status' => 'READY',
                        'last_error_code' => null,
                        'version' => 1,
                        'created_at' => $stamp,
                        'updated_at' => $stamp,
                    ]);
                }
            }

            $this->audit->recordFor(
                $clinicId,
                (string) $actor->getKey(),
                (string) $actor->display_name,
                'google_calendar.oauth_connected',
                'integration_accounts',
                $accountId,
                null,
                [
                    'email' => $email,
                    'calendar_id' => $selectedCalendarId,
                    'linked_resources_count' => count($activeResources),
                    'has_refresh_token' => $refreshToken !== null,
                ],
                $correlationId,
            );

            return [
                'account_id' => $accountId,
                'linked_count' => count($activeResources),
            ];
        });

        // Synchronisation initiale immédiate hors transaction (best-effort : la connexion reste acquise).
        $syncedAppointments = 0;
        if ($persisted['linked_count'] > 0) {
            try {
                $syncResult = $this->reconciliation->syncAutomated(
                    clinicId: $clinicId,
                    jobName: 'GoogleOAuthInitialSync',
                    correlationId: $correlationId,
                    resourceId: null,
                    fullResync: true,
                    now: $nowUtc,
                );
                $syncedAppointments = is_int($syncResult['pushed_appointments'] ?? null)
                    ? $syncResult['pushed_appointments']
                    : 0;
            } catch (Throwable) {
                // La connexion OAuth est enregistrée ; l'utilisateur pourra relancer la synchro manuellement.
            }
        }

        return [
            'ok' => true,
            'return_to' => $returnTo,
            'reason' => null,
            'email' => $email,
            'synced_appointments' => $syncedAppointments,
        ];
    }

    /**
     * Change l'agenda Google cible (ex. Agenda principal ou agenda secondaire dédié au cabinet)
     * et relance une synchronisation complète hors transaction.
     *
     * @return array<string, mixed>
     */
    public function selectCalendar(
        User $actor,
        string $calendarId,
        string $correlationId,
        ?CarbonImmutable $now = null,
    ): array {
        $trimmedId = trim($calendarId);
        if ($trimmedId === '' || mb_strlen($trimmedId) > 255) {
            throw BusinessError::validation(['calendar_id' => ['Identifiant d’agenda Google invalide.']]);
        }

        $clinicId = (string) $actor->clinic_id;
        $nowUtc = ($now ?? CarbonImmutable::now('UTC'))->utc();

        $this->transactions->run(function () use ($actor, $clinicId, $trimmedId, $correlationId, $nowUtc): void {
            $locks = new TransactionLocks($clinicId);
            $locks->clinic();

            $account = DB::table('integration_accounts')
                ->where('clinic_id', $clinicId)
                ->where('provider', 'GOOGLE')
                ->whereIn('status', IntegrationMode::OPERATIONAL_STATUSES)
                ->orderByRaw("CASE status WHEN 'ACTIVE' THEN 0 ELSE 1 END")
                ->orderBy('id')
                ->first();

            if ($account === null) {
                throw BusinessError::notFound('Aucun compte Google Agenda connecté pour ce cabinet.');
            }

            $lockedAccount = $locks->integrationAccount((string) $account->id);
            assert($lockedAccount !== null);

            $publicConfig = $this->decodePublicConfig($lockedAccount->public_configuration);
            $calendars = $this->normalizeCalendars($publicConfig['available_calendars'] ?? null);
            $publicConfig['calendar_id'] = $trimmedId;
            $publicConfig['calendar_label'] = $this->calendarSummaryFor($calendars, $trimmedId);
            $publicConfig['auto_sync'] = true;

            $stamp = SchedulingInput::stamp($nowUtc);
            DB::table('integration_accounts')
                ->where('clinic_id', $clinicId)
                ->where('id', $lockedAccount->id)
                ->update([
                    'public_configuration' => json_encode($publicConfig, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE),
                    'version' => (int) $lockedAccount->version + 1,
                    'updated_at' => $stamp,
                ]);

            $states = DB::table('calendar_sync_states')
                ->where('clinic_id', $clinicId)
                ->where('integration_account_id', $lockedAccount->id)
                ->where('status', '<>', 'NOT_CONFIGURED')
                ->orderBy('id')
                ->get()
                ->all();

            foreach ($states as $state) {
                $lockedState = $locks->calendarSyncState((string) $state->id);
                if ($lockedState === null) {
                    continue;
                }
                if ((string) $lockedState->external_calendar_id === $trimmedId) {
                    continue;
                }
                DB::table('calendar_sync_states')
                    ->where('clinic_id', $clinicId)
                    ->where('id', $lockedState->id)
                    ->update([
                        'external_calendar_id' => $trimmedId,
                        'sync_token_ciphertext' => null,
                        'token_encryption_key_id' => null,
                        'pending_page_token' => null,
                        'status' => 'READY',
                        'last_error_code' => null,
                        'version' => (int) $lockedState->version + 1,
                        'updated_at' => $stamp,
                    ]);
            }

            // Supprime les anciens liens d'événements de l'ancien calendrier afin de pousser vers le nouveau.
            DB::table('external_links')
                ->where('clinic_id', $clinicId)
                ->where('integration_account_id', $lockedAccount->id)
                ->where('external_entity_type', 'GOOGLE_CALENDAR_EVENT')
                ->delete();

            $this->audit->recordFor(
                $clinicId,
                (string) $actor->getKey(),
                (string) $actor->display_name,
                'google_calendar.calendar_changed',
                'integration_accounts',
                (string) $lockedAccount->id,
                null,
                ['calendar_id' => $trimmedId],
                $correlationId,
            );
        });

        // Resynchronisation complète hors transaction vers le nouvel agenda choisi.
        if (! $this->mode->isDisabled()) {
            try {
                $this->reconciliation->syncAutomated(
                    clinicId: $clinicId,
                    jobName: 'GoogleCalendarSelected',
                    correlationId: $correlationId,
                    resourceId: null,
                    fullResync: true,
                    now: $nowUtc,
                );
            } catch (Throwable) {
                // Best-effort : le changement d'agenda reste sauvegardé.
            }
        }

        return $this->status($clinicId);
    }

    /**
     * Déconnecte le compte Google Agenda du cabinet : révoque le jeton côté Google (hors transaction),
     * efface les secrets chiffrés et désactive les états de synchronisation sans toucher aux RDV locaux.
     *
     * @return array<string, mixed>
     */
    public function disconnect(User $actor, string $correlationId, ?CarbonImmutable $now = null): array
    {
        $clinicId = (string) $actor->clinic_id;
        $nowUtc = ($now ?? CarbonImmutable::now('UTC'))->utc();

        $accounts = DB::table('integration_accounts')
            ->where('clinic_id', $clinicId)
            ->where('provider', 'GOOGLE')
            ->orderBy('id')
            ->get()
            ->all();

        // Révocation best-effort hors transaction avant effacement des jetons locaux.
        if (! $this->mode->isDisabled()) {
            $oauthClient = $this->oauthClients->make();
            foreach ($accounts as $account) {
                if (! is_string($account->credentials_ciphertext) || $account->credentials_ciphertext === '') {
                    continue;
                }
                $creds = $this->tryDecryptCredentials($account->credentials_ciphertext);
                $tokenToRevoke = is_string($creds['refresh_token'] ?? null) && trim($creds['refresh_token']) !== ''
                    ? trim($creds['refresh_token'])
                    : (is_string($creds['access_token'] ?? null) ? trim($creds['access_token']) : '');
                if ($tokenToRevoke !== '') {
                    $oauthClient->revokeToken($tokenToRevoke);
                }
            }
        }

        $this->transactions->run(function () use ($actor, $clinicId, $correlationId, $nowUtc): void {
            $locks = new TransactionLocks($clinicId);
            $locks->clinic();

            $stamp = SchedulingInput::stamp($nowUtc);

            $googleAccounts = DB::table('integration_accounts')
                ->where('clinic_id', $clinicId)
                ->where('provider', 'GOOGLE')
                ->orderBy('id')
                ->get()
                ->all();

            $disabledAccountIds = [];
            foreach ($googleAccounts as $account) {
                $locked = $locks->integrationAccount((string) $account->id);
                if ($locked === null) {
                    continue;
                }
                $disabledAccountIds[] = (string) $locked->id;
                DB::table('integration_accounts')
                    ->where('clinic_id', $clinicId)
                    ->where('id', $locked->id)
                    ->update([
                        'status' => 'DISABLED',
                        'credentials_ciphertext' => null,
                        'encryption_key_id' => null,
                        'token_expires_at' => null,
                        'version' => (int) $locked->version + 1,
                        'updated_at' => $stamp,
                    ]);
            }

            $states = DB::table('calendar_sync_states')
                ->where('clinic_id', $clinicId)
                ->orderBy('id')
                ->get()
                ->all();

            foreach ($states as $state) {
                $lockedState = $locks->calendarSyncState((string) $state->id);
                if ($lockedState === null) {
                    continue;
                }
                DB::table('calendar_sync_states')
                    ->where('clinic_id', $clinicId)
                    ->where('id', $lockedState->id)
                    ->update([
                        'status' => 'NOT_CONFIGURED',
                        'sync_token_ciphertext' => null,
                        'token_encryption_key_id' => null,
                        'pending_page_token' => null,
                        'last_error_code' => null,
                        'version' => (int) $lockedState->version + 1,
                        'updated_at' => $stamp,
                    ]);
            }

            $this->audit->recordFor(
                $clinicId,
                (string) $actor->getKey(),
                (string) $actor->display_name,
                'google_calendar.oauth_disconnected',
                'integration_accounts',
                $disabledAccountIds[0] ?? null,
                null,
                ['disconnected_accounts' => count($disabledAccountIds)],
                $correlationId,
            );
        });

        return $this->status($clinicId);
    }

    /**
     * @return array{ok: false, return_to: string, reason: string, email: null, synced_appointments: int}
     */
    private function callbackFailure(string $returnTo, string $reason): array
    {
        return [
            'ok' => false,
            'return_to' => $returnTo,
            'reason' => $reason,
            'email' => null,
            'synced_appointments' => 0,
        ];
    }

    private function sanitizeReturnTo(?string $raw): string
    {
        if (! is_string($raw)) {
            return '/agenda';
        }
        $trimmed = trim($raw);
        if ($trimmed === '' || ! str_starts_with($trimmed, '/') || str_starts_with($trimmed, '//')) {
            return '/agenda';
        }
        if (str_contains($trimmed, "\r") || str_contains($trimmed, "\n") || str_contains($trimmed, '\\')) {
            return '/agenda';
        }
        $path = parse_url($trimmed, PHP_URL_PATH);
        if (! is_string($path) || ! str_starts_with($path, '/')) {
            return '/agenda';
        }

        return $path;
    }

    /**
     * @return array<string, mixed>
     */
    private function decodePublicConfig(mixed $raw): array
    {
        if (! is_string($raw) || trim($raw) === '') {
            return [];
        }
        $decoded = json_decode($raw, true);

        return is_array($decoded) ? $decoded : [];
    }

    /**
     * @return array<string, mixed>
     */
    private function tryDecryptCredentials(string $ciphertext): array
    {
        try {
            return $this->crypto->decryptJson($ciphertext);
        } catch (Throwable) {
            $decoded = json_decode($ciphertext, true);

            return is_array($decoded) ? $decoded : [];
        }
    }

    /**
     * @return list<array{id: string, summary: string, primary: bool}>
     */
    private function normalizeCalendars(mixed $raw): array
    {
        if (! is_array($raw)) {
            return [];
        }

        $result = [];
        foreach ($raw as $item) {
            if (! is_array($item) || ! is_string($item['id'] ?? null) || trim($item['id']) === '') {
                continue;
            }
            $result[] = [
                'id' => trim($item['id']),
                'summary' => is_string($item['summary'] ?? null) && trim($item['summary']) !== ''
                    ? trim($item['summary'])
                    : trim($item['id']),
                'primary' => (bool) ($item['primary'] ?? false),
            ];
        }

        return $result;
    }

    /**
     * @param  list<array{id: string, summary: string, primary: bool}>  $calendars
     */
    private function calendarSummaryFor(array $calendars, string $calendarId): string
    {
        foreach ($calendars as $calendar) {
            if ($calendar['id'] === $calendarId) {
                return $calendar['summary'];
            }
        }

        return $calendarId === 'primary' ? 'Agenda principal' : $calendarId;
    }
}
