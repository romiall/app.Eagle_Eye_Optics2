<?php

namespace App\Http\Controllers\Api\V1;

use App\Domain\Scheduling\CalendarReconciliation;
use App\Domain\Scheduling\Handlers\DecidePublicBookingHandler;
use App\Http\Controllers\CommandController;
use App\Http\Middleware\AssignCorrelationId;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * Décision de la gérante sur une demande de réservation publique (L2D02) : confirmation ou refus, par le chemin central
 * de commandes (clé d'idempotence obligatoire, droit `agenda.write`). Le dépôt de la demande par le visiteur et la
 * consultation de la liste restent dans `PublicBookingController`.
 */
final class PublicBookingDecisionController extends CommandController
{
    public function confirm(Request $request, CalendarReconciliation $reconciliation, string $id): JsonResponse
    {
        $result = $this->dispatchBody($request, DecidePublicBookingHandler::CONFIRM, $id);

        $user = $request->user();
        $resourceId = is_string($result->result['resource_id'] ?? null)
            ? $result->result['resource_id']
            : null;
        if ($user instanceof User && $resourceId !== null) {
            $reconciliation->syncResourceIfAutoSyncEnabled(
                clinicId: (string) $user->clinic_id,
                resourceId: $resourceId,
                correlationId: AssignCorrelationId::current($request),
            );
        }

        return new JsonResponse(['data' => $result->result]);
    }

    public function reject(Request $request, string $id): JsonResponse
    {
        $result = $this->dispatchBody($request, DecidePublicBookingHandler::REJECT, $id);

        return new JsonResponse(['data' => $result->result]);
    }
}
