<?php

namespace App\Http\Controllers\Api\V1;

use App\Domain\Scheduling\CalendarReconciliation;
use App\Domain\Scheduling\GoogleCalendarConnection;
use App\Domain\Shared\BusinessError;
use App\Http\Controllers\Controller;
use App\Http\Middleware\AssignCorrelationId;
use App\Http\Resources\PublicBookingPresenter;
use App\Models\User;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;

/**
 * Synchronisation Google Calendar (L2D02) et connexion OAuth 2.0 en un clic :
 * état de connexion, démarrage OAuth, callback Google, changement d'agenda cible,
 * synchronisation manuelle et déconnexion propre.
 */
final class GoogleCalendarController extends Controller
{
    public function status(Request $request, GoogleCalendarConnection $connection): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.read']);

        return new JsonResponse([
            'data' => $connection->status((string) $actor->clinic_id),
        ]);
    }

    public function startOAuth(Request $request, GoogleCalendarConnection $connection): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.write']);
        /** @var array<string, mixed> $payload */
        $payload = $request->json()->all();
        $returnTo = is_string($payload['return_to'] ?? null) ? $payload['return_to'] : '/agenda';

        return new JsonResponse([
            'data' => $connection->startOAuth($actor, $returnTo),
        ]);
    }

    public function oauthCallback(Request $request, GoogleCalendarConnection $connection): RedirectResponse
    {
        $code = $request->query('code');
        $state = $request->query('state');
        $error = $request->query('error');

        $outcome = $connection->completeOAuthCallback(
            code: is_string($code) ? $code : null,
            state: is_string($state) ? $state : null,
            googleError: is_string($error) ? $error : null,
            correlationId: AssignCorrelationId::current($request),
        );

        $query = $outcome['ok']
            ? array_filter([
                'google' => 'connected',
                'synced' => $outcome['synced_appointments'] > 0 ? (string) $outcome['synced_appointments'] : null,
            ], static fn (?string $value): bool => $value !== null)
            : [
                'google' => 'error',
                'reason' => $outcome['reason'] ?? 'oauth_failed',
            ];

        return redirect()->to($outcome['return_to'].'?'.http_build_query($query));
    }

    public function selectCalendar(Request $request, GoogleCalendarConnection $connection): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.write']);
        /** @var array<string, mixed> $payload */
        $payload = $request->json()->all();
        $calendarId = is_string($payload['calendar_id'] ?? null) ? $payload['calendar_id'] : '';

        return new JsonResponse([
            'data' => $connection->selectCalendar(
                actor: $actor,
                calendarId: $calendarId,
                correlationId: AssignCorrelationId::current($request),
            ),
        ]);
    }

    public function disconnect(Request $request, GoogleCalendarConnection $connection): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.write']);

        return new JsonResponse([
            'data' => $connection->disconnect(
                actor: $actor,
                correlationId: AssignCorrelationId::current($request),
            ),
        ]);
    }

    public function states(Request $request, CalendarReconciliation $reconciliation): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.read']);

        return new JsonResponse([
            'data' => array_map(
                PublicBookingPresenter::syncState(...),
                $reconciliation->listStates((string) $actor->clinic_id),
            ),
        ]);
    }

    /**
     * Synchronisation avec Google : appelle le fournisseur (hors de toute transaction). Opération à appel fournisseur,
     * classée comme telle dans MutationRoutesTest ; la liaison d'un agenda est une commande (CalendarSyncStateController).
     */
    public function sync(Request $request, CalendarReconciliation $reconciliation): JsonResponse
    {
        $actor = $this->actor($request, ['integration.manage', 'agenda.write']);
        $idempotencyKey = $this->requireIdempotencyKey($request);
        /** @var array<string, mixed> $payload */
        $payload = $request->json()->all();

        $result = $reconciliation->syncFromHttp(
            actor: $actor,
            correlationId: AssignCorrelationId::current($request),
            idempotencyKey: $idempotencyKey,
            payload: $payload,
        );

        return new JsonResponse(['data' => $result]);
    }

    /**
     * @param  list<string>  $anyPermissions
     */
    private function actor(Request $request, array $anyPermissions): User
    {
        $user = $request->user();
        if (! $user instanceof User) {
            throw new AuthenticationException;
        }

        foreach ($anyPermissions as $permission) {
            if ($user->hasPermission($permission)) {
                return $user;
            }
        }

        throw BusinessError::forbidden('Droit insuffisant pour accéder à la synchronisation Google Calendar.');
    }

    private function requireIdempotencyKey(Request $request): string
    {
        $raw = $request->header('Idempotency-Key');
        $trimmed = is_string($raw) ? trim($raw) : '';
        if ($trimmed === '') {
            throw BusinessError::validation([
                'Idempotency-Key' => ['En-tête Idempotency-Key obligatoire.'],
            ]);
        }

        return $trimmed;
    }
}
