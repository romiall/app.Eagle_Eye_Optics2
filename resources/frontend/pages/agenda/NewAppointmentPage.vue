<script setup lang="ts">
/**
 * Prise de rendez-vous (S01 ; fichier 02 « Le bouton Programmer un RDV choisit service, professionnel/ressource,
 * début et durée, puis confirme »), EN LIGNE : patient (présélectionné depuis sa fiche ou un contrôle à programmer,
 * ou recherché), prestation, ressource, jour et heure (saisie directe HH:MM ou choix d'un créneau libre lu sur
 * le serveur). Le rendez-vous n'est dit « confirmé » qu'à la réponse du serveur ; un créneau pris entre-temps ou hors
 * ouverture est refusé et les créneaux sont relus. Double clic ou coupure : la même clé d'idempotence, jamais deux
 * rendez-vous. Aucune donnée clinique.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'

import {
  clinicTimeZone,
  clinicToday,
  formatDayFr,
  formatInstantFr,
  formatTimeFr,
} from '@/app/clinicTime'
import { getAgendaConfiguration, listAvailableSlots } from '@/app/services/agenda'
import type { MutationOutcome } from '@/app/services/mutations'
import { getPatient, searchPatients } from '@/app/services/patients'
import { useMutation } from '@/app/services/useMutation'
import { canOnScreen, moduleOpenOnScreen, revalidateSession } from '@/app/session'
import SlotOption from '@/components/agenda/SlotOption.vue'
import StepCard from '@/components/agenda/StepCard.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import ComboboxField, {
  type ComboboxOption,
  type ComboboxSearchResult,
} from '@/components/form/ComboboxField.vue'
import DateField from '@/components/form/DateField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TimeField from '@/components/form/TimeField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import { dayOpeningSummary, parseClockTime } from '@/domain/agenda/agenda'
import type { AgendaConfiguration, AvailableSlots } from '@/domain/contracts/generated'
import { patientDisplayName } from '@/domain/patients/identity'
import { CivilDate } from '@/domain/values/civilDate'
import { isUlid } from '@/domain/values/ulid'
import { setCreatePatientPrefill } from '@/pages/patients/createPrefill'
import SalesReadMessage from '@/pages/sales/SalesReadMessage.vue'
import { useServerRead } from '@/pages/today/useServerRead'

import { addMinutesToInstant, clinicClockTime, localInstant } from './localTime'

interface ChosenPatient {
  id: string
  name: string
  recordNumber: string
}

const route = useRoute()
const timeZone = clinicTimeZone()
const mutation = useMutation()
const saving = computed(() => mutation.state.value === 'saving')

const queryPatient = typeof route.query['patient'] === 'string' ? route.query['patient'] : null
const queryFollowUp = typeof route.query['suivi'] === 'string' ? route.query['suivi'] : null
const queryDay = typeof route.query['jour'] === 'string' ? route.query['jour'] : null
const queryTime = typeof route.query['heure'] === 'string' ? route.query['heure'] : null
const queryResource = typeof route.query['ressource'] === 'string' ? route.query['ressource'] : null
const queryService =
  typeof route.query['prestation'] === 'string' ? route.query['prestation'] : null
const followUpId = queryFollowUp !== null && isUlid(queryFollowUp) ? queryFollowUp : null
const requestedResourceId = queryResource !== null && isUlid(queryResource) ? queryResource : null
const requestedServiceId = queryService !== null && isUlid(queryService) ? queryService : null
const initialDay = ((): string => {
  if (queryDay !== null) {
    try {
      const parsed = CivilDate.parse(queryDay)
      if (parsed !== null) return parsed.toString()
    } catch {
      // Date invalide dans l'adresse ignorée au profit du jour civil du cabinet.
    }
  }
  return clinicToday().toString()
})()
const initialTime = ((): string | null => {
  if (queryTime === null) return null
  const parsed = parseClockTime(queryTime)
  return parsed.ok ? parsed.time : null
})()

// --- Patient ---------------------------------------------------------------------------------------
const patient = shallowRef<ChosenPatient | null>(null)
const patientIdChoice = ref<string | null>(null)
const patientError = ref<string | null>(null)
const lastSearchQuery = ref('')
const knownPatients = new Map<string, ChosenPatient>()
const canCreatePatient = computed(
  () => canOnScreen('patient.create') && moduleOpenOnScreen('patients'),
)
const canOpenPatient = computed(() => canOnScreen('patient.read') && moduleOpenOnScreen('patients'))
const canRegisterArrival = computed(
  () => canOnScreen('visit.register') && moduleOpenOnScreen('today'),
)

if (queryPatient !== null && isUlid(queryPatient)) {
  void getPatient(queryPatient)
    .then((outcome) => {
      const found = outcome.data
      const chosen = {
        id: found.id,
        name: patientDisplayName(found.last_name, found.first_names),
        recordNumber: found.record_number,
      }
      knownPatients.set(chosen.id, chosen)
      patient.value = chosen
      patientIdChoice.value = chosen.id
    })
    .catch(() => {
      patientError.value = 'La fiche du patient n’a pas pu être lue : recherchez-le ci-dessous.'
    })
}

async function searchForPatients(query: string): Promise<ComboboxSearchResult> {
  lastSearchQuery.value = query
  const page = (await searchPatients(query)).data
  const options: ComboboxOption[] = page.data.map((row) => {
    const item: ChosenPatient = {
      id: row.id,
      name: patientDisplayName(row.last_name, row.first_names),
      recordNumber: row.record_number,
    }
    knownPatients.set(item.id, item)
    const details = [`Dossier ${row.record_number}`, row.phone_primary].filter(Boolean).join(' · ')
    return {
      value: item.id,
      label: item.name,
      description: details,
    }
  })
  return page.meta.total > page.data.length
    ? {
        options,
        notice: `${page.meta.total} fiches correspondent : précisez la recherche.`,
      }
    : options
}

function onSelectPatient(option: ComboboxOption | null): void {
  patientError.value = null
  patient.value = option === null ? null : (knownPatients.get(option.value) ?? null)
}

function clearPatient(): void {
  patient.value = null
  patientIdChoice.value = null
}

function shiftSlotDay(delta: number): void {
  let base: CivilDate
  try {
    base = (day.value === null ? null : CivilDate.parse(day.value)) ?? clinicToday()
  } catch {
    base = clinicToday()
  }
  day.value = base.addDays(delta).toString()
  void loadSlots()
}

// --- Prestation, ressource, jour, heure et créneau -------------------------------------------------
const dayField = ref<{ commit: () => boolean } | null>(null)
const timeField = ref<{ commit: () => boolean } | null>(null)
const configuration = useServerRead<AgendaConfiguration>(() => getAgendaConfiguration())
const serviceId = ref<string | null>(null)
const resourceId = ref<string | null>(null)
const day = ref<string | null>(initialDay)
const chosenTime = ref<string | null>(initialTime)
const slots = shallowRef<AvailableSlots | null>(null)
const slotsState = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const chosenSlot = ref<string | null>(null)
const reason = ref('')
const formError = ref<string | null>(null)
const confirmed = ref<{
  label: string
  appointmentId: string
  patientId: string
  day: string
} | null>(null)

const activeServices = computed(() =>
  (configuration.data.value?.services ?? []).filter((service) => service.active),
)
const activeResources = computed(() =>
  (configuration.data.value?.resources ?? []).filter((resource) => resource.active),
)
const serviceOptions = computed(() =>
  activeServices.value.map((service) => ({
    value: service.id,
    label: `${service.name} (${service.duration_minutes} min)`,
  })),
)
const resourceOptions = computed(() =>
  activeResources.value.map((resource) => ({
    value: resource.id,
    label: resource.professional_name
      ? `${resource.name} (${resource.professional_name})`
      : resource.name,
  })),
)
const selectedService = computed(
  () => activeServices.value.find((service) => service.id === serviceId.value) ?? null,
)
const selectedResource = computed(
  () => activeResources.value.find((resource) => resource.id === resourceId.value) ?? null,
)
const parsedDay = computed((): CivilDate | null => {
  if (day.value === null) return null
  try {
    return CivilDate.parse(day.value)
  } catch {
    return null
  }
})
const resourceOpeningSummary = computed(() => {
  if (parsedDay.value === null || selectedResource.value === null) return null
  return dayOpeningSummary(parsedDay.value, [selectedResource.value])
})

/** Intervalle complet (début + fin UTC) déduit d'un créneau libre coché ou du couple Jour + Heure. */
const resolvedInterval = computed(
  (): {
    starts_at: string
    ends_at: string
    matchedSlot: boolean
  } | null => {
    const slot = slots.value?.slots.find((candidate) => candidate.starts_at === chosenSlot.value)
    if (slot !== undefined) {
      return { starts_at: slot.starts_at, ends_at: slot.ends_at, matchedSlot: true }
    }
    if (parsedDay.value === null || chosenTime.value === null || selectedService.value === null) {
      return null
    }
    const startsAt = localInstant(parsedDay.value, chosenTime.value, timeZone)
    if (startsAt === null) return null
    return {
      starts_at: startsAt,
      ends_at: addMinutesToInstant(startsAt, selectedService.value.duration_minutes),
      matchedSlot: false,
    }
  },
)

const noConfiguration = computed(
  () =>
    configuration.state.value === 'ready' &&
    (serviceOptions.value.length === 0 || resourceOptions.value.length === 0),
)

function matchSlotForTime(time: string | null): void {
  if (time === null || slots.value === null) {
    chosenSlot.value = null
    return
  }
  const found = slots.value.slots.find(
    (candidate) => clinicClockTime(candidate.starts_at, timeZone) === time,
  )
  chosenSlot.value = found?.starts_at ?? null
}

function onTimeInput(next: string | null): void {
  formError.value = null
  matchSlotForTime(next)
}

watch(chosenSlot, (slotStart) => {
  if (slotStart === null) return
  formError.value = null
  const clock = clinicClockTime(slotStart, timeZone)
  if (chosenTime.value !== clock) chosenTime.value = clock
})

watch(
  () => configuration.data.value,
  (loaded) => {
    if (loaded === null) return
    let autoChosen = false
    if (serviceId.value === null) {
      const fromUrl =
        requestedServiceId !== null &&
        serviceOptions.value.some((option) => option.value === requestedServiceId)
          ? requestedServiceId
          : null
      if (fromUrl !== null) {
        serviceId.value = fromUrl
        autoChosen = true
      } else if (serviceOptions.value.length === 1) {
        serviceId.value = serviceOptions.value[0]!.value
        autoChosen = true
      }
    }
    if (resourceId.value === null) {
      const fromUrl =
        requestedResourceId !== null &&
        resourceOptions.value.some((option) => option.value === requestedResourceId)
          ? requestedResourceId
          : null
      if (fromUrl !== null) {
        resourceId.value = fromUrl
        autoChosen = true
      } else if (resourceOptions.value.length === 1) {
        resourceId.value = resourceOptions.value[0]!.value
        autoChosen = true
      }
    }
    if (autoChosen && serviceId.value !== null && resourceId.value !== null) {
      void loadSlots()
    }
  },
  { immediate: true },
)

async function loadSlots(): Promise<void> {
  slots.value = null
  chosenSlot.value = null
  if (serviceId.value === null || resourceId.value === null || parsedDay.value === null) return
  slotsState.value = 'loading'
  try {
    slots.value = (
      await listAvailableSlots(parsedDay.value.toString(), resourceId.value, serviceId.value)
    ).data
    slotsState.value = 'ready'
    matchSlotForTime(chosenTime.value)
  } catch {
    slotsState.value = 'failed'
  }
}

async function afterOutcome(
  outcome: MutationOutcome,
  details: { label: string; appointmentId: string; patientId: string; day: string },
): Promise<void> {
  switch (outcome.kind) {
    case 'synced':
      confirmed.value = details
      return
    case 'refused':
      if (outcome.error.code === 'SLOT_UNAVAILABLE' || outcome.error.status === 409) {
        formError.value = outcome.error.message
        chosenTime.value = null
        mutation.reset()
        await loadSlots()
        return
      }
      formError.value = Object.values(outcome.error.fields)[0]?.[0] ?? outcome.error.message
      return
    case 'session-expired':
    case 'reauthentication-required':
      void revalidateSession().catch(() => undefined)
      formError.value = mutation.failureMessage.value
      return
    default:
      formError.value = mutation.failureMessage.value
  }
}

async function submit(): Promise<void> {
  if (saving.value) return
  formError.value = null
  const dayOk = dayField.value?.commit() ?? true
  const timeOk = timeField.value?.commit() ?? true
  if (patient.value === null) {
    formError.value = 'Choisissez le patient du rendez-vous.'
    return
  }
  if (!dayOk || !timeOk || parsedDay.value === null) {
    formError.value = 'Indiquez un jour et une heure valides (format HH:MM).'
    return
  }
  const interval = resolvedInterval.value
  if (serviceId.value === null || resourceId.value === null || interval === null) {
    formError.value =
      'Choisissez la prestation, la ressource, le jour et l’heure (ou un créneau libre).'
    return
  }
  const note = reason.value.trim()
  const label = `${patient.value.name}, ${formatInstantFr(interval.starts_at)}`
  const appointmentId = mutation.effectId('appointment_id')
  const chosenDay = parsedDay.value.toString()
  await afterOutcome(
    await mutation.submit({
      name: 'CreateAppointment',
      payload: {
        appointment_id: appointmentId,
        patient_id: patient.value.id,
        prospect_contact_id: null,
        follow_up_id: followUpId,
        resource_id: resourceId.value,
        service_id: serviceId.value,
        starts_at: interval.starts_at,
        ends_at: interval.ends_at,
        administrative_reason: note === '' ? null : note,
      },
    }),
    { label, appointmentId, patientId: patient.value.id, day: chosenDay },
  )
}

function another(): void {
  confirmed.value = null
  chosenSlot.value = null
  chosenTime.value = null
  reason.value = ''
  mutation.reset()
  void loadSlots()
}
</script>

<template>
  <section aria-labelledby="titre-nouveau-rdv" class="page-stack max-w-4xl">
    <PageHeader
      title-id="titre-nouveau-rdv"
      title="Nouveau rendez-vous"
      icon="calendar-plus"
      subtitle="Choisissez le patient, la prestation, la ressource, puis le jour et l’heure du rendez-vous."
      :back="{
        to: { name: 'agenda', ...(day ? { query: { jour: day } } : {}) },
        label: 'Retour à l’agenda',
      }"
    />

    <StateMessage
      v-if="confirmed"
      state="success"
      :title="`Rendez-vous confirmé par le serveur : ${confirmed.label}`"
    >
      <template #action>
        <div class="flex flex-wrap gap-3">
          <LinkButton :to="{ name: 'agenda', query: { jour: confirmed.day } }" variant="primary">
            <AppIcon name="agenda" />
            Voir l’agenda
          </LinkButton>
          <LinkButton
            v-if="canRegisterArrival && confirmed.day === clinicToday().toString()"
            :to="{
              name: 'arrivee',
              query: { patient: confirmed.patientId, 'rendez-vous': confirmed.appointmentId },
            }"
            variant="secondary"
          >
            <AppIcon name="arrival" />
            Enregistrer l’arrivée
          </LinkButton>
          <LinkButton
            v-if="canOpenPatient"
            :to="{ name: 'patient', params: { id: confirmed.patientId } }"
            variant="secondary"
          >
            <AppIcon name="user" />
            Ouvrir la fiche du patient
          </LinkButton>
          <AppButton variant="secondary" @click="another">
            <AppIcon name="plus" />
            Autre rendez-vous
          </AppButton>
        </div>
      </template>
    </StateMessage>

    <template v-else>
      <p
        v-if="followUpId"
        class="flex max-w-prose items-start gap-3 rounded-xl border border-gold bg-gold-soft p-4 text-ink"
      >
        <AppIcon name="info" class="mt-0.5 text-gold-ink" />
        <span
          >Ce rendez-vous programme un contrôle recommandé : le contrôle passera « rendez-vous
          programmé ».</span
        >
      </p>

      <StepCard :step="1" title="Patient" :done="patient !== null">
        <fieldset class="space-y-4">
          <legend class="sr-only">Patient</legend>
          <div
            v-if="patient"
            class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-l-4 border-line border-l-gold bg-primary-soft p-4"
          >
            <p class="flex min-w-0 items-center gap-3">
              <span
                aria-hidden="true"
                class="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface text-gold-ink"
              >
                <AppIcon name="user" />
              </span>
              <span class="min-w-0 break-words">
                <span class="block font-semibold">{{ patient.name }}</span>
                <span class="sr-only"> · </span>
                <span class="block text-sm text-muted">Dossier {{ patient.recordNumber }}</span>
              </span>
            </p>
            <AppButton variant="secondary" @click="clearPatient">Changer de patient</AppButton>
          </div>
          <template v-else>
            <ComboboxField
              v-model="patientIdChoice"
              label="Rechercher un patient"
              control-id="rdv-recherche"
              :search="searchForPatients"
              hint="Nom, prénom, téléphone ou numéro de dossier (au moins 2 caractères)."
              empty-text="Aucun patient ne correspond à cette recherche."
              unavailable-text="Recherche indisponible : cela ne prouve pas que le patient n’existe pas. Réessayez."
              @select="onSelectPatient"
            />
            <div
              v-if="canCreatePatient"
              class="flex flex-wrap items-center gap-2 text-sm text-muted"
            >
              <span>Le patient n’a pas encore de dossier ?</span>
              <LinkButton
                :to="{ name: 'patient-nouveau' }"
                variant="ghost"
                @click="setCreatePatientPrefill(lastSearchQuery, 'appointment')"
              >
                Créer une fiche patient
              </LinkButton>
            </div>
          </template>
          <p
            v-if="patientError"
            role="alert"
            class="flex items-start gap-2 text-sm font-medium text-danger"
          >
            <AppIcon name="alert" :size="18" />
            <span>{{ patientError }}</span>
          </p>
        </fieldset>
      </StepCard>

      <SalesReadMessage
        v-if="configuration.state.value !== 'ready'"
        :state="configuration.state.value"
        subject="la configuration de l’agenda"
        :error="configuration.error.value"
        @retry="configuration.reload()"
      />
      <StateMessage v-else-if="noConfiguration" state="empty" title="Agenda non configuré">
        Aucune prestation ou ressource active : la gérante les crée dans « Agenda », « Configuration
        » (aucun horaire n’est inventé).
      </StateMessage>

      <form v-else class="space-y-6 sm:space-y-8" novalidate @submit.prevent="submit">
        <StepCard
          :step="2"
          title="Prestation et ressource"
          :done="serviceId !== null && resourceId !== null"
        >
          <div class="form-grid">
            <SelectField
              v-model="serviceId"
              label="Prestation"
              placeholder="Choisir une prestation…"
              :options="serviceOptions"
              control-id="rdv-prestation"
              required
              @update:model-value="loadSlots"
            />
            <SelectField
              v-model="resourceId"
              label="Professionnel ou salle"
              placeholder="Choisir une ressource…"
              :options="resourceOptions"
              control-id="rdv-ressource"
              required
              @update:model-value="loadSlots"
            />
          </div>
        </StepCard>

        <StepCard :step="3" title="Jour et heure" :done="parsedDay !== null && chosenTime !== null">
          <div class="form-grid">
            <DateField
              ref="dayField"
              v-model="day"
              label="Jour"
              control-id="rdv-jour"
              required
              @update:model-value="loadSlots"
            />
            <TimeField
              ref="timeField"
              v-model="chosenTime"
              label="Heure"
              control-id="rdv-heure"
              required
              hint="Format HH:MM (ex. 09:30) ou choisissez un créneau libre."
              @update:model-value="onTimeInput"
            />
          </div>

          <div class="flex flex-wrap gap-2">
            <AppButton variant="secondary" @click="shiftSlotDay(-1)">
              <AppIcon name="chevron-left" :size="18" />
              Jour précédent
            </AppButton>
            <AppButton variant="secondary" @click="shiftSlotDay(1)">
              Jour suivant
              <AppIcon name="chevron-right" :size="18" />
            </AppButton>
          </div>

          <p v-if="resourceOpeningSummary" class="flex items-center gap-2 text-sm text-muted">
            <AppIcon name="clock" :size="16" class="text-gold" />
            <span>Horaires d’ouverture ce jour : {{ resourceOpeningSummary }}</span>
          </p>

          <p
            v-if="parsedDay !== null && chosenTime !== null"
            class="rounded-xl border border-gold bg-gold-soft/40 px-4 py-3 text-sm font-medium text-ink"
          >
            <template v-if="resolvedInterval && selectedService">
              Horaire retenu :
              <strong class="tabular-nums"
                >{{ formatDayFr(parsedDay) }}, {{ formatTimeFr(resolvedInterval.starts_at) }} –
                {{ formatTimeFr(resolvedInterval.ends_at) }}</strong
              >
              ({{ selectedService.duration_minutes }} min).
              <span v-if="!resolvedInterval.matchedSlot" class="text-muted">
                Vérifié par le serveur à la confirmation.
              </span>
            </template>
            <template v-else>
              Horaire retenu :
              <strong class="tabular-nums"
                >{{ formatDayFr(parsedDay) }} à {{ chosenTime.replace(':', 'h') }}</strong
              >
              — choisissez la prestation et la ressource.
            </template>
          </p>

          <p
            v-if="slotsState === 'loading'"
            role="status"
            class="flex items-center gap-2 text-muted"
          >
            <AppIcon name="clock" :size="18" />
            Lecture des créneaux libres…
          </p>
          <p
            v-else-if="slotsState === 'failed'"
            role="alert"
            class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-danger bg-danger-soft p-3 font-medium text-danger"
          >
            <span class="inline-flex items-start gap-2">
              <AppIcon name="alert" :size="18" class="mt-0.5" />
              Créneaux indisponibles : la lecture du serveur a échoué.
            </span>
            <AppButton variant="ghost" @click="loadSlots">Réessayer</AppButton>
          </p>
          <fieldset v-else-if="slots" class="space-y-3">
            <legend class="font-semibold">
              Créneau libre du {{ formatDayFr(CivilDate.fromString(slots.date)) }} ({{
                slots.duration_minutes
              }}
              min)
            </legend>
            <p
              v-if="slots.slots.length === 0"
              class="flex items-center gap-2 rounded-xl border border-dashed border-line bg-canvas px-4 py-3 text-muted"
            >
              <AppIcon name="calendar" class="text-gold" />
              Aucun créneau libre ce jour-là pour cette ressource.
            </p>
            <div class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,6.5rem),1fr))] gap-2">
              <SlotOption v-for="slot in slots.slots" :key="slot.starts_at">
                <input
                  v-model="chosenSlot"
                  type="radio"
                  name="rdv-creneau"
                  :value="slot.starts_at"
                  class="size-4 shrink-0 accent-primary"
                />
                <span>{{ formatTimeFr(slot.starts_at) }}</span>
              </SlotOption>
            </div>
          </fieldset>
          <p v-else-if="serviceId === null || resourceId === null" class="text-sm text-muted">
            Choisissez aussi la prestation et la ressource pour voir les créneaux libres du jour.
          </p>
        </StepCard>

        <StepCard :step="4" title="Note et confirmation">
          <TextAreaField
            v-model="reason"
            label="Note administrative (facultative)"
            hint="Information d’accueil seulement, aucune information médicale."
            control-id="rdv-note"
            :rows="2"
            :maxlength="4000"
          />

          <p
            v-if="formError"
            role="alert"
            class="rounded-xl border border-danger bg-danger-soft p-3 font-medium text-danger"
          >
            <span aria-hidden="true">⚠ </span>{{ formError }}
          </p>
          <div class="form-actions">
            <AppButton
              type="submit"
              variant="primary"
              :pending="saving"
              pending-label="Confirmation en cours…"
            >
              <AppIcon name="check" />
              Confirmer le rendez-vous
            </AppButton>
            <LinkButton :to="{ name: 'agenda' }" variant="ghost">Annuler</LinkButton>
          </div>
        </StepCard>
      </form>
    </template>
  </section>
</template>
