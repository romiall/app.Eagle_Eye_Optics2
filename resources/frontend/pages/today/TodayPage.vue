<script setup lang="ts">
/**
 * Aujourd'hui (P03 ; fichier 02 : « File patients » ; fichier 04 : écran « Aujourd'hui », AT05). La
 * file du jour des arrivées du cabinet, lue sur le serveur : jour civil du cabinet par défaut (jamais un
 * minuit UTC), jour précédent ou suivant, ou une date saisie. « Enregistrer une arrivée » n'apparaît
 * qu'avec le droit visit.register ; la file elle-même se lit avec visit.register OU agenda.read.
 *
 * Contrôle du paiement de l'examen INACTIF (défaut) : l'écran le dit en toutes lettres et n'affirme
 * jamais qu'un examen est réglé, soldé ou gratuit ; « Démarrer l'examen » (C01) n'est PAS bloqué par le
 * règlement. Contrôle ACTIF (`clinic.exam_fee_control = BILLED`, P03 avec B04 et B06) : l'écran dit que
 * l'examen ne démarre qu'avec la facture de frais de la visite encaissée ou une dispense accordée par la
 * gérante ; chaque visite porte son marqueur (voir `VisitQueue`). Un achat ou un retrait n'impose aucun
 * examen.
 *
 * Présentation (charte du logo) : en-tête d'écran avec la date civile du cabinet au-dessus du titre,
 * encadré du contrôle du paiement de l'examen, barre de choix du jour en carte, puis la file.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { clinicToday, formatDayFr } from '@/app/clinicTime'
import { useNetworkStatus } from '@/app/network'
import { can, canOnScreen, examFeeControlledOnScreen, moduleOpenOnScreen } from '@/app/session'
import StateMessage from '@/components/feedback/StateMessage.vue'
import DateField from '@/components/form/DateField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import { CivilDate } from '@/domain/values/civilDate'
import { shiftDay } from '@/domain/patients/visits'

import { takeArrivalFlash } from './flash'
import VisitQueue from './VisitQueue.vue'

const flash = takeArrivalFlash()

/** Jour affiché (`AAAA-MM-JJ`) : le jour civil du cabinet à l'ouverture de l'écran. */
const day = ref(clinicToday().toString())
const page = ref(1)
/** Incrémenté pour relire la même page (actualiser, « Aujourd'hui » déjà affiché). */
const run = ref(0)
/** Remonte le champ de date quand un bouton change le jour : une saisie refusée ne reste pas affichée. */
const fieldKey = ref(0)
const focusResults = ref(false)
const announcement = ref('')
const queueRef = ref<{ reload: () => void } | null>(null)
const { online } = useNetworkStatus()

/** Actualisation discrète de la file du jour toutes les 45 s quand l'onglet est visible et libre. */
const AUTO_REFRESH_MS = 45_000
let refreshTimer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  refreshTimer = setInterval(() => {
    if (!isToday.value || !online.value) return
    if (document.visibilityState !== 'visible') return
    if (document.querySelector('dialog[open]') !== null) return
    queueRef.value?.reload()
  }, AUTO_REFRESH_MS)
})

onBeforeUnmount(() => {
  if (refreshTimer !== null) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
})

const canRegister = computed(() => can('visit.register'))
/** La mention de « Démarrer l'examen » n'a de sens que pour qui peut le faire, module ouvert (C01). */
const mentionsExamStart = computed(
  () => canOnScreen('clinical.write') && moduleOpenOnScreen('consultations'),
)
/** Le serveur contrôle réellement le paiement de l'examen (`/auth/me`). */
const examFeeControlled = computed(() => examFeeControlledOnScreen())
const queueKey = computed(() => `${day.value}\u{1F}${page.value}\u{1F}${run.value}`)
const isToday = computed(() => day.value === clinicToday().toString())
/** Date civile du cabinet à l'ouverture de l'écran, au-dessus du titre (« jeudi 15 octobre 2026 »). */
const todayLabel = formatDayFr(clinicToday())
const title = computed(() => {
  const label = formatDayFr(CivilDate.fromString(day.value))
  return isToday.value ? `File du jour : ${label} (aujourd’hui)` : `File du jour : ${label}`
})

/** Affiche un autre jour (première page) ; `remountField` remet le champ de date à ce jour. */
function show(newDay: string, remountField: boolean): void {
  announcement.value = 'Chargement de la file du jour…'
  focusResults.value = false
  day.value = newDay
  page.value = 1
  run.value += 1
  if (remountField) fieldKey.value += 1
}

function shift(days: number): void {
  const next = shiftDay(day.value, days)
  if (next !== null) show(next, true)
}

function showToday(): void {
  show(clinicToday().toString(), true)
}

function refresh(): void {
  announcement.value = 'Actualisation de la file du jour…'
  focusResults.value = false
  run.value += 1
}

/** Date saisie et lue par le champ : un champ vidé ou refusé (null) ne change pas le jour affiché. */
function chooseDay(chosen: string | null): void {
  if (chosen === null || chosen === day.value) return
  show(chosen, false)
}

function goToPage(next: number): void {
  announcement.value = 'Chargement de la page…'
  focusResults.value = true
  page.value = next
}
</script>

<template>
  <section aria-labelledby="titre-aujourdhui" class="flex flex-col gap-4 sm:gap-5">
    <PageHeader
      title-id="titre-aujourdhui"
      title="Aujourd’hui"
      icon="today"
      :eyebrow="todayLabel"
      subtitle="Arrivées du cabinet, état de chaque visite et suite à donner."
    >
      <template v-if="canRegister" #actions>
        <LinkButton :to="{ name: 'arrivee' }" variant="primary"
          ><AppIcon name="arrival" :size="18" />Enregistrer une arrivée</LinkButton
        >
      </template>
    </PageHeader>

    <StateMessage v-if="flash" state="success" :title="flash" />

    <details
      :class="[
        'group rounded-xl border border-line border-l-4 bg-surface px-3.5 py-2.5 shadow-card sm:px-4',
        examFeeControlled ? 'border-l-accent' : 'border-l-warning',
      ]"
    >
      <summary class="flex cursor-pointer list-none items-center gap-3">
        <span
          aria-hidden="true"
          :class="[
            'flex size-7 shrink-0 items-center justify-center rounded-lg',
            examFeeControlled ? 'bg-accent-soft text-accent' : 'bg-warning-soft text-warning',
          ]"
        >
          <AppIcon :name="examFeeControlled ? 'shield' : 'alert'" :size="15" />
        </span>
        <span class="min-w-0 flex-1 text-sm font-medium text-ink">
          <template v-if="examFeeControlled">
            Contrôle des frais d’examen actif (encaissement ou dispense requis avant l’examen).
          </template>
          <template v-else> Le contrôle du paiement de l’examen n’est pas encore actif. </template>
        </span>
        <span
          class="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-primary underline underline-offset-4"
          >En savoir plus
          <AppIcon
            name="chevron-down"
            :size="15"
            class="transition-transform group-open:rotate-180"
        /></span>
      </summary>
      <p
        v-if="examFeeControlled"
        class="mt-2.5 max-w-prose border-t border-line pt-2.5 text-sm text-muted"
      >
        Les frais d’examen sont contrôlés : un examen de vue ou un contrôle de suivi ne démarre
        qu’avec la facture de frais de la visite encaissée, ou une dispense accordée par la gérante.
        Un achat direct ou un retrait de commande n’impose aucun examen.
      </p>
      <p v-else class="mt-2.5 max-w-prose border-t border-line pt-2.5 text-sm text-muted">
        Une arrivée pour un examen de vue ou un contrôle de suivi n’est donc pas bloquée faute de
        règlement, et cet écran ne dit rien de l’état du règlement de l’examen.
        <template v-if="mentionsExamStart">
          Démarrer l’examen n’est pas non plus bloqué par le règlement.
        </template>
        Un achat direct ou un retrait de commande n’impose aucun examen.
      </p>
    </details>

    <div
      role="group"
      aria-label="Choisir le jour affiché"
      class="card toolbar gap-3 p-3.5 sm:px-5 sm:py-4"
    >
      <!-- Deux blocs pleine largeur (`w-full`), quelle que soit la largeur du texte (la CI Linux a des
           polices plus larges que Windows) : la navigation du jour, seule sur sa ligne et sans
           décalage d'étiquette ; puis la date et « Actualiser la file », empilées jusqu'à 1024 px
           (à côté du menu, la colonne de la date rétrécit et son étiquette passerait sur deux lignes,
           ce qui décalerait la saisie du bouton) et côte à côte, alignés sur la saisie, au-delà. -->
      <div
        class="flex w-full flex-wrap items-center justify-between gap-2 border-b border-line pb-3"
      >
        <div
          class="inline-flex w-full flex-wrap gap-1 rounded-xl border border-line bg-canvas p-1 *:grow sm:w-auto sm:*:grow-0"
        >
          <AppButton variant="ghost" size="sm" @click="shift(-1)"
            ><AppIcon name="chevron-left" :size="16" />Jour précédent</AppButton
          >
          <AppButton :variant="isToday ? 'secondary' : 'ghost'" size="sm" @click="showToday"
            >Aujourd’hui</AppButton
          >
          <AppButton variant="ghost" size="sm" @click="shift(1)"
            >Jour suivant<AppIcon name="chevron-right" :size="16"
          /></AppButton>
        </div>
      </div>
      <div class="flex w-full flex-col gap-3 lg:flex-row lg:items-start">
        <div class="min-w-0 sm:w-80">
          <DateField
            :key="fieldKey"
            label="Jour affiché"
            :model-value="day"
            field="date"
            control-id="aujourdhui-jour"
            required
            @update:model-value="chooseDay"
          />
        </div>
        <AppButton
          variant="secondary"
          size="sm"
          class="sm:self-start lg:mt-(--field-label-offset) lg:ml-auto lg:self-auto"
          @click="refresh"
          ><AppIcon name="refresh" :size="16" />Actualiser la file</AppButton
        >
      </div>
    </div>

    <p role="status" aria-live="polite" class="sr-only">{{ announcement }}</p>

    <VisitQueue
      ref="queueRef"
      :key="queueKey"
      :date="day"
      :page="page"
      :title="title"
      :focus-on-load="focusResults"
      @page="goToPage"
      @summary="announcement = $event"
    />
  </section>
</template>
