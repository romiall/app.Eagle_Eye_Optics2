<script setup lang="ts">
/**
 * Actions d'en-tête communes aux trois onglets du dossier patient (Identité, Activité, Prescriptions) :
 * démarrer une consultation en un clic, arriver au cabinet, prendre un rendez-vous, préparer un devis,
 * facturer ou modifier la fiche, selon les droits du compte et les modules ouverts.
 */
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'

import { ApiError } from '@/app/api'
import { clinicToday } from '@/app/clinicTime'
import { useMutation } from '@/app/services/useMutation'
import { listDayVisits } from '@/app/services/visits'
import { can, enabledModules, revalidateSession, session } from '@/app/session'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import {
  buildStartConsultationPayload,
  currentInstant as clinicalCurrentInstant,
} from '@/domain/clinical/payload'
import type { Patient, Visit, VisitsStatus } from '@/domain/contracts/generated'
import {
  buildRegisterVisitPayload,
  currentInstant as visitCurrentInstant,
  existingVisits,
  isExamReason,
} from '@/domain/patients/visits'
import { isUlid } from '@/domain/values/ulid'

const props = defineProps<{ patient: Patient }>()

const router = useRouter()
const visitMutation = useMutation()
const consultationMutation = useMutation()
const startingConsultation = ref(false)
const quickError = ref<string | null>(null)

const OPEN_VISIT_STATUSES: readonly VisitsStatus[] = [
  'ARRIVED',
  'AWAITING_EXAM_FEE',
  'READY_FOR_EXAM',
  'IN_CONSULTATION',
]

const localSession = computed(() => session.status === 'local')
const living = computed(
  () => !props.patient.archived && props.patient.merged_into_patient_id === null,
)
const canEdit = computed(() => can('patient.update') && living.value)
const canStartConsultation = computed(
  () =>
    !localSession.value &&
    can('visit.register') &&
    can('clinical.write') &&
    can('clinical.read') &&
    enabledModules.value.includes('today') &&
    enabledModules.value.includes('consultations') &&
    living.value,
)
const canRegisterArrival = computed(
  () =>
    !localSession.value &&
    can('visit.register') &&
    enabledModules.value.includes('today') &&
    living.value,
)
const canBook = computed(
  () =>
    !localSession.value &&
    can('agenda.write') &&
    enabledModules.value.includes('agenda') &&
    living.value,
)
const canQuote = computed(
  () =>
    !localSession.value &&
    can('invoice.create') &&
    enabledModules.value.includes('sales') &&
    living.value,
)
const canInvoice = computed(
  () =>
    (can('invoice.create') || can('exam_fee.collect')) &&
    enabledModules.value.includes('sales') &&
    living.value,
)

function readRecordField(result: unknown, key: string): string | null {
  const data =
    typeof result === 'object' && result !== null && 'data' in result
      ? (result as { data: unknown }).data
      : null
  if (typeof data !== 'object' || data === null) return null
  const value = (data as Record<string, unknown>)[key]
  return typeof value === 'string' && value !== '' ? value : null
}

async function startFromVisit(visit: Pick<Visit, 'id' | 'patient_id'>): Promise<void> {
  let effectiveAt: string
  try {
    effectiveAt = clinicalCurrentInstant()
  } catch {
    quickError.value = 'L’heure de cet appareil n’est pas valide.'
    return
  }
  const outcome = await consultationMutation.submit({
    name: 'StartConsultation',
    path: { id: visit.id },
    payload: buildStartConsultationPayload(
      visit,
      consultationMutation.effectId('consultation_id'),
      effectiveAt,
    ),
  })
  if (outcome.kind === 'synced') {
    const serverId = readRecordField(outcome.result, 'id')
    const id =
      serverId !== null && isUlid(serverId)
        ? serverId
        : consultationMutation.effectId('consultation_id')
    await router.push({ name: 'consultation', params: { id } })
    return
  }
  if (outcome.kind === 'session-expired' || outcome.kind === 'reauthentication-required') {
    void revalidateSession().catch(() => undefined)
  }
  quickError.value =
    consultationMutation.failureMessage.value ??
    'Impossible de démarrer la consultation pour le moment.'
}

async function startQuickConsultation(): Promise<void> {
  if (startingConsultation.value) return
  startingConsultation.value = true
  quickError.value = null
  try {
    let openVisit: Visit | null = null
    try {
      const day = await listDayVisits(clinicToday().toString())
      openVisit =
        existingVisits(day.data.visits, props.patient.id).find(
          (visit) => isExamReason(visit.reason) && OPEN_VISIT_STATUSES.includes(visit.status),
        ) ?? null
      if (openVisit === null && day.data.truncated) {
        quickError.value =
          'La file du jour est trop longue pour vérifier automatiquement les arrivées : utilisez « Enregistrer une arrivée » ou la file du jour.'
        return
      }
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 419)) {
        void revalidateSession().catch(() => undefined)
        quickError.value = 'Votre session a expiré : reconnectez-vous.'
        return
      }
      quickError.value =
        'Impossible de lire la file du jour : vérifiez la connexion ou utilisez « Enregistrer une arrivée ».'
      return
    }

    if (openVisit !== null) {
      if (openVisit.consultation_id !== null && openVisit.consultation_id !== undefined) {
        await router.push({ name: 'consultation', params: { id: openVisit.consultation_id } })
        return
      }
      if (openVisit.status === 'AWAITING_EXAM_FEE') {
        quickError.value =
          'Les frais d’examen doivent être encaissés (ou dispensés) avant de démarrer cette consultation.'
        return
      }
      await startFromVisit(openVisit)
      return
    }

    let at: string
    try {
      at = visitCurrentInstant()
    } catch {
      quickError.value = 'L’heure de cet appareil n’est pas valide.'
      return
    }
    const visitId = visitMutation.effectId('visit_id')
    const visitOutcome = await visitMutation.submit({
      name: 'RegisterVisit',
      payload: buildRegisterVisitPayload(
        { patient_id: props.patient.id, reason: 'EXAM', administrative_note: null },
        { visitId },
        at,
      ),
    })
    if (visitOutcome.kind !== 'synced') {
      if (
        visitOutcome.kind === 'session-expired' ||
        visitOutcome.kind === 'reauthentication-required'
      ) {
        void revalidateSession().catch(() => undefined)
      }
      quickError.value =
        visitMutation.failureMessage.value ??
        'Impossible d’enregistrer l’arrivée pour démarrer la consultation.'
      return
    }
    const status = readRecordField(visitOutcome.result, 'status')
    if (status === 'AWAITING_EXAM_FEE') {
      quickError.value =
        'Arrivée enregistrée : les frais d’examen doivent être encaissés (ou dispensés) avant de démarrer la consultation.'
      return
    }
    const returnedVisitId = readRecordField(visitOutcome.result, 'id')
    await startFromVisit({
      id: returnedVisitId !== null && isUlid(returnedVisitId) ? returnedVisitId : visitId,
      patient_id: props.patient.id,
    })
  } finally {
    startingConsultation.value = false
  }
}
</script>

<template>
  <template
    v-if="
      canStartConsultation || canRegisterArrival || canBook || canQuote || canInvoice || canEdit
    "
  >
    <AppButton
      v-if="canStartConsultation"
      variant="primary"
      :pending="startingConsultation"
      pending-label="Ouverture…"
      @click="startQuickConsultation"
      ><AppIcon name="stethoscope" :size="18" />Démarrer une consultation</AppButton
    >
    <LinkButton
      v-if="canRegisterArrival"
      :to="{ name: 'arrivee', query: { patient: props.patient.id } }"
      variant="secondary"
      ><AppIcon name="arrival" :size="18" />Enregistrer une arrivée</LinkButton
    >
    <LinkButton
      v-if="canBook"
      :to="{ name: 'rendez-vous-nouveau', query: { patient: props.patient.id } }"
      variant="secondary"
      ><AppIcon name="calendar-plus" :size="18" />Prendre un rendez-vous</LinkButton
    >
    <LinkButton
      v-if="canQuote"
      :to="{ name: 'devis-nouveau', query: { patient: props.patient.id } }"
      variant="secondary"
      ><AppIcon name="clipboard" :size="18" />Nouveau devis</LinkButton
    >
    <LinkButton
      v-if="canInvoice"
      :to="{ name: 'facture-nouvelle', query: { patient: props.patient.id } }"
      variant="secondary"
      ><AppIcon name="file-plus" :size="18" />Créer une facture</LinkButton
    >
    <LinkButton
      v-if="canEdit"
      :to="{ name: 'patient-modifier', params: { id: props.patient.id } }"
      :variant="canStartConsultation ? 'secondary' : 'primary'"
      ><AppIcon name="edit" :size="18" />Modifier</LinkButton
    >
    <p
      v-if="quickError"
      role="alert"
      class="flex basis-full items-start gap-1.5 text-sm font-medium text-danger"
    >
      <AppIcon name="alert" :size="16" class="mt-0.5 shrink-0" /><span>{{ quickError }}</span>
    </p>
  </template>
</template>
