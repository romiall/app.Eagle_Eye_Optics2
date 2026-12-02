<?php

namespace Tests\Feature\Scheduling;

use App\Support\Integrations\GoogleCalendar\FakeGoogleCalendarClient;
use App\Support\Integrations\GoogleCalendar\FakeGoogleOAuthClient;
use App\Support\Integrations\IntegrationCrypto;
use Illuminate\Http\Client\Request as HttpClientRequest;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\Support\AgendaFixtures;
use Tests\Support\MigratedDatabase;
use Tests\TestCase;

final class GoogleCalendarOAuthTest extends TestCase
{
    use AgendaFixtures;
    use MigratedDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        app(FakeGoogleCalendarClient::class)->reset();
        app(FakeGoogleOAuthClient::class)->reset();
    }

    public function test_one_click_google_oauth_flow_connects_links_resources_auto_syncs_and_disconnects(): void
    {
        $this->bootAgenda(['agenda', 'today', 'patients', 'consultations', 'communication']);

        // Un rendez-vous déjà existant avant la connexion doit être synchronisé dès le retour OAuth.
        $initialAppointmentId = $this->book([
            'starts_at' => '2026-10-23T09:00:00.000Z',
            'ends_at' => '2026-10-23T09:30:00.000Z',
            'administrative_reason' => 'Myopie sévère confidentielle',
        ])->assertCreated()->json('data.id');

        // 1. Statut initial déconnecté.
        $initialStatus = $this->read($this->manager, '/api/v1/integrations/google/status')->assertOk();
        $this->assertFalse($initialStatus->json('data.connected'));
        $this->assertTrue($initialStatus->json('data.oauth_configured'));
        $this->assertSame('fake', $initialStatus->json('data.mode'));

        // Un profil sans agenda.write ni integration.manage (caissière) lit le statut mais ne peut pas connecter.
        $cashier = $this->makeStaff($this->clinicId, 'CASHIER', 'caisse.gcal');
        $this->read($cashier, '/api/v1/integrations/google/status')->assertOk();
        $this->send($cashier, 'POST', '/api/v1/integrations/google/oauth/start', [])->assertStatus(403);
        $this->send($cashier, 'POST', '/api/v1/integrations/google/disconnect', [])->assertStatus(403);

        // 2. Démarrage OAuth en 1 clic par l'accueil (`agenda.write`).
        $startResp = $this->send($this->reception, 'POST', '/api/v1/integrations/google/oauth/start', [
            'return_to' => '/agenda',
        ])->assertOk();
        $authUrl = (string) $startResp->json('data.authorization_url');
        $this->assertStringContainsString('/api/v1/integrations/google/oauth/callback', $authUrl);
        $this->assertStringContainsString('state=', $authUrl);

        // 3. Callback Google SANS cookie de session (simule la redirection cross-site depuis accounts.google.com).
        $callbackResp = $this->get($authUrl);
        $callbackResp->assertRedirect();
        $location = (string) $callbackResp->headers->get('Location');
        $this->assertStringContainsString('/agenda?google=connected', $location);
        $this->assertStringContainsString('synced=1', $location);

        // Le `state` est strictement à usage unique : un rejeu est refusé proprement.
        $replayResp = $this->get($authUrl);
        $replayResp->assertRedirect('/agenda?google=error&reason=expired_state');

        // 4. Vérification base : compte chiffré via IntegrationCrypto, état de synchro lié automatiquement, zéro secret en clair.
        $account = DB::table('integration_accounts')
            ->where('clinic_id', $this->clinicId)
            ->where('provider', 'GOOGLE')
            ->first();
        $this->assertNotNull($account);
        $this->assertSame('ACTIVE', $account->status);
        $this->assertSame('cabinet.optique@gmail.com', $account->external_account_id);
        $this->assertStringStartsWith('v1:', (string) $account->credentials_ciphertext);
        $this->assertStringNotContainsString('fake-google-access', (string) $account->credentials_ciphertext);

        $decrypted = app(IntegrationCrypto::class)->decryptJson((string) $account->credentials_ciphertext);
        $this->assertStringStartsWith('fake-google-access-', (string) ($decrypted['access_token'] ?? ''));
        $this->assertStringStartsWith('fake-google-refresh-', (string) ($decrypted['refresh_token'] ?? ''));

        $this->assertDatabaseHas('calendar_sync_states', [
            'clinic_id' => $this->clinicId,
            'integration_account_id' => $account->id,
            'resource_id' => $this->resourceId,
            'external_calendar_id' => 'primary',
            'status' => 'READY',
        ]);

        /** @var FakeGoogleCalendarClient $fakeCalendar */
        $fakeCalendar = app(FakeGoogleCalendarClient::class);
        $pushedInitial = $fakeCalendar->pushedEvents('primary');
        $this->assertCount(1, $pushedInitial);
        $this->assertSame($initialAppointmentId, $pushedInitial[0]['appointment_id']);
        $this->assertStringNotContainsString('myopie', strtolower($pushedInitial[0]['summary']));

        // Le statut reflète le compte connecté sans jamais exposer aucun secret.
        $connectedStatus = $this->read($this->reception, '/api/v1/integrations/google/status')->assertOk();
        $this->assertTrue($connectedStatus->json('data.connected'));
        $this->assertSame('cabinet.optique@gmail.com', $connectedStatus->json('data.account.email'));
        $this->assertSame('primary', $connectedStatus->json('data.account.calendar_id'));
        $this->assertSame(1, $connectedStatus->json('data.linked_resources_count'));
        $this->assertArrayNotHasKey('credentials_ciphertext', $connectedStatus->json('data.account'));
        $this->assertArrayNotHasKey('access_token', $connectedStatus->json('data.account'));

        // 5. Auto-synchronisation temps réel à la création, déplacement et annulation d'un rendez-vous.
        $secondId = $this->book([
            'starts_at' => '2026-10-23T10:00:00.000Z',
            'ends_at' => '2026-10-23T10:30:00.000Z',
        ])->assertCreated()->json('data.id');

        $pushedAfterBook = $fakeCalendar->pushedEvents('primary');
        $this->assertCount(2, $pushedAfterBook);
        $this->assertContains($secondId, array_column($pushedAfterBook, 'appointment_id'));

        $this->send($this->reception, 'POST', "/api/v1/appointments/{$secondId}/reschedule", [
            'expected_version' => 1,
            'starts_at' => '2026-10-23T13:30:00.000Z',
            'ends_at' => '2026-10-23T14:00:00.000Z',
        ])->assertOk();

        $rescheduledEvent = collect($fakeCalendar->pushedEvents('primary'))->firstWhere('appointment_id', $secondId);
        $this->assertNotNull($rescheduledEvent);
        $this->assertSame('2026-10-23T13:30:00.000Z', $rescheduledEvent['starts_at']);

        $this->send($this->reception, 'POST', "/api/v1/appointments/{$secondId}/cancel", [
            'expected_version' => 2,
            'reason' => 'Client empêché',
        ])->assertOk();

        // Le lien externe du rendez-vous annulé a été supprimé côté Google et en base.
        $this->assertDatabaseMissing('external_links', [
            'clinic_id' => $this->clinicId,
            'local_entity_type' => 'appointments',
            'local_entity_id' => $secondId,
        ]);

        // 6. Changement d'agenda Google cible (ex. agenda secondaire dédié au cabinet).
        $switched = $this->send($this->reception, 'POST', '/api/v1/integrations/google/calendar', [
            'calendar_id' => 'cabinet-rdv@group.calendar.google.com',
        ])->assertOk();
        $this->assertSame('cabinet-rdv@group.calendar.google.com', $switched->json('data.account.calendar_id'));
        $this->assertCount(1, $fakeCalendar->pushedEvents('cabinet-rdv@group.calendar.google.com'));

        // 7. Déconnexion propre : jeton révoqué, secrets effacés, rendez-vous locaux conservés.
        $disconnected = $this->send($this->reception, 'POST', '/api/v1/integrations/google/disconnect', [])->assertOk();
        $this->assertFalse($disconnected->json('data.connected'));
        $this->assertNotEmpty(app(FakeGoogleOAuthClient::class)->revokedTokens());

        $freshAccount = DB::table('integration_accounts')->where('id', $account->id)->first();
        $this->assertNotNull($freshAccount);
        $this->assertSame('DISABLED', $freshAccount->status);
        $this->assertNull($freshAccount->credentials_ciphertext);
        $this->assertDatabaseHas('appointments', ['id' => $initialAppointmentId, 'status' => 'CONFIRMED']);
    }

    public function test_oauth_callback_handles_user_denial_and_invalid_state_cleanly(): void
    {
        $this->bootAgenda(['agenda', 'today', 'patients', 'consultations', 'communication']);

        $this->get('/api/v1/integrations/google/oauth/callback?state=invalid&code=abc')
            ->assertRedirect('/agenda?google=error&reason=invalid_state');

        $startResp = $this->send($this->manager, 'POST', '/api/v1/integrations/google/oauth/start', [
            'return_to' => '/agenda',
        ])->assertOk();
        parse_str((string) parse_url((string) $startResp->json('data.authorization_url'), PHP_URL_QUERY), $params);
        $state = (string) ($params['state'] ?? '');

        $this->get('/api/v1/integrations/google/oauth/callback?error=access_denied&state='.$state)
            ->assertRedirect('/agenda?google=error&reason=access_denied');

        $this->assertDatabaseMissing('integration_accounts', [
            'clinic_id' => $this->clinicId,
            'provider' => 'GOOGLE',
        ]);
    }

    public function test_live_mode_oauth_exchange_crypto_decryption_and_auto_token_refresh_with_http_fake(): void
    {
        $this->bootAgenda(['agenda', 'today', 'patients', 'consultations', 'communication']);

        config([
            'app.url' => 'https://app-eagleseye.com',
            'eeo.integrations.mode' => 'live',
            'eeo.integrations.google.client_id' => 'test-google-client-id.apps.googleusercontent.com',
            'eeo.integrations.google.client_secret' => 'test-google-client-secret',
            'eeo.integrations.google.redirect_uri' => '',
        ]);

        // Un rendez-vous à synchroniser.
        $this->book([
            'starts_at' => '2026-10-23T09:00:00.000Z',
            'ends_at' => '2026-10-23T09:30:00.000Z',
        ])->assertCreated();

        Http::fake([
            'https://oauth2.googleapis.com/token' => Http::sequence()
                ->push([
                    'access_token' => 'live-access-token-1',
                    'refresh_token' => 'live-refresh-token-1',
                    'expires_in' => 3600,
                    'token_type' => 'Bearer',
                    'scope' => 'https://www.googleapis.com/auth/calendar.events',
                ], 200)
                ->push([
                    'access_token' => 'live-access-token-refreshed-2',
                    'expires_in' => 3600,
                    'token_type' => 'Bearer',
                ], 200),
            'https://www.googleapis.com/oauth2/v2/userinfo' => Http::response([
                'email' => 'praticienne@gmail.com',
                'name' => 'Dr Optique',
            ], 200),
            'https://www.googleapis.com/calendar/v3/users/me/calendarList*' => Http::response([
                'items' => [
                    ['id' => 'praticienne@gmail.com', 'summary' => 'praticienne@gmail.com', 'primary' => true],
                ],
            ], 200),
            'https://www.googleapis.com/calendar/v3/calendars/primary/events*' => Http::response([
                'items' => [],
                'nextSyncToken' => 'live-sync-token-1',
                'id' => 'gcal-live-evt-1',
                'etag' => '"etag-live-1"',
            ], 200),
        ]);

        $startResp = $this->send($this->manager, 'POST', '/api/v1/integrations/google/oauth/start', [
            'return_to' => '/agenda',
        ])->assertOk();
        $authUrl = (string) $startResp->json('data.authorization_url');

        $this->assertStringStartsWith('https://accounts.google.com/o/oauth2/v2/auth?', $authUrl);
        parse_str((string) parse_url($authUrl, PHP_URL_QUERY), $authParams);
        $this->assertSame('offline', $authParams['access_type'] ?? null);
        $this->assertSame('consent', $authParams['prompt'] ?? null);
        $this->assertSame('S256', $authParams['code_challenge_method'] ?? null);
        $this->assertSame('https://app-eagleseye.com/api/v1/integrations/google/oauth/callback', $authParams['redirect_uri'] ?? null);

        $callback = $this->get('/api/v1/integrations/google/oauth/callback?code=google-auth-code-xyz&state='.$authParams['state']);
        $callback->assertRedirect();
        $this->assertStringContainsString('/agenda?google=connected', (string) $callback->headers->get('Location'));

        $account = DB::table('integration_accounts')
            ->where('clinic_id', $this->clinicId)
            ->where('provider', 'GOOGLE')
            ->first();
        $this->assertNotNull($account);
        $this->assertSame('praticienne@gmail.com', $account->external_account_id);

        // Vérifie que la synchronisation initiale a bien utilisé le jeton déchiffré via IntegrationCrypto.
        Http::assertSent(static fn (HttpClientRequest $req): bool => str_contains($req->url(), '/calendars/primary/events')
            && $req->hasHeader('Authorization', 'Bearer live-access-token-1'));

        // Simule un jeton expiré pour vérifier le rafraîchissement automatique avant appel Google Calendar.
        DB::table('integration_accounts')
            ->where('id', $account->id)
            ->update(['token_expires_at' => '2026-10-20 07:00:00.000000']);

        $syncResp = $this->send($this->manager, 'POST', '/api/v1/integrations/google/sync', [
            'resource_id' => $this->resourceId,
            'full_resync' => false,
        ], 'live-refresh-sync-1')->assertOk();
        $this->assertSame('READY', $syncResp->json('data.states.0.status'));

        Http::assertSent(static fn (HttpClientRequest $req): bool => $req->url() === 'https://oauth2.googleapis.com/token'
            && ($req['grant_type'] ?? null) === 'refresh_token'
            && ($req['refresh_token'] ?? null) === 'live-refresh-token-1');

        Http::assertSent(static fn (HttpClientRequest $req): bool => str_contains($req->url(), '/calendars/primary/events')
            && $req->hasHeader('Authorization', 'Bearer live-access-token-refreshed-2'));

        $refreshedRow = DB::table('integration_accounts')->where('id', $account->id)->first();
        $this->assertNotNull($refreshedRow);
        $refreshedCreds = app(IntegrationCrypto::class)->decryptJson((string) $refreshedRow->credentials_ciphertext);
        $this->assertSame('live-access-token-refreshed-2', $refreshedCreds['access_token'] ?? null);
        $this->assertSame('live-refresh-token-1', $refreshedCreds['refresh_token'] ?? null);
    }

    public function test_live_mode_reports_clear_503_when_oauth_credentials_are_missing(): void
    {
        $this->bootAgenda(['agenda', 'today', 'patients', 'consultations', 'communication']);

        config([
            'eeo.integrations.mode' => 'live',
            'eeo.integrations.google.client_id' => '',
            'eeo.integrations.google.client_secret' => '',
        ]);

        $status = $this->read($this->manager, '/api/v1/integrations/google/status')->assertOk();
        $this->assertFalse($status->json('data.oauth_configured'));
        $this->assertSame('live', $status->json('data.mode'));

        $this->send($this->manager, 'POST', '/api/v1/integrations/google/oauth/start', [])
            ->assertStatus(503)
            ->assertJsonPath('error.code', 'GOOGLE_OAUTH_NOT_CONFIGURED');
    }

    public function test_google_outage_during_auto_sync_never_fails_appointment_creation(): void
    {
        $this->bootAgenda(['agenda', 'today', 'patients', 'consultations', 'communication']);

        $startResp = $this->send($this->reception, 'POST', '/api/v1/integrations/google/oauth/start', [])->assertOk();
        $this->get((string) $startResp->json('data.authorization_url'))->assertRedirect();

        app(FakeGoogleCalendarClient::class)->failNextSyncFor('primary', 'GOOGLE_TIMEOUT');

        // La prise de rendez-vous doit réussir (201) même si Google Calendar ne répond pas.
        $createdId = $this->book([
            'starts_at' => '2026-10-23T14:00:00.000Z',
            'ends_at' => '2026-10-23T14:30:00.000Z',
        ])->assertCreated()->json('data.id');

        $this->assertDatabaseHas('appointments', [
            'id' => $createdId,
            'status' => 'CONFIRMED',
        ]);
        $this->assertDatabaseHas('calendar_sync_states', [
            'clinic_id' => $this->clinicId,
            'resource_id' => $this->resourceId,
            'status' => 'ERROR',
            'last_error_code' => 'GOOGLE_TIMEOUT',
        ]);
    }
}
