<script setup lang="ts">
/**
 * Liste des devis (L1D07) : les plus récents d'abord, 25 par page, avec le destinataire (patient ou prospect), le
 * statut À L'INSTANT (un devis émis dont la validité est passée est « expiré ») et la dernière révision. Filtres
 * appliqués PAR LE SERVEUR : état et patient (`?patient=<identifiant>` depuis sa fiche ou recherche directe). Une
 * liste qui n'a pas pu être lue est « indisponible », jamais « aucun devis ». Un devis n'est ni une facture ni un
 * encaissement : aucun reste à encaisser n'est affiché ici.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import { clinicTimeZone, formatInstantFr } from '@/app/clinicTime'
import { getPatient, searchPatients } from '@/app/services/patients'
import { listQuotes } from '@/app/services/quotes'
import { canOnScreen, moduleOpenOnScreen } from '@/app/session'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import ComboboxField, {
  type ComboboxOption,
  type ComboboxSearchResult,
} from '@/components/form/ComboboxField.vue'
import { formatDateFr } from '@/components/form/format'
import SelectField from '@/components/form/SelectField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import { quoteStatusLabel, quoteStatusSymbol, recipientLabel } from '@/domain/billing/quote'
import type { Patient, QuotePage, QuotesStatus } from '@/domain/contracts/generated'
import { patientDisplayName } from '@/domain/patients/identity'
import { isUlid } from '@/domain/values/ulid'
import { useServerRead } from '@/pages/today/useServerRead'

import { takeSalesFlash } from './flash'
import { formatMoney } from './format'
import SalesReadMessage from './SalesReadMessage.vue'

const STATUSES: readonly QuotesStatus[] = [
  'DRAFT',
  'ISSUED',
  'ACCEPTED',
  'DECLINED',
  'EXPIRED',
  'CONVERTED',
]

const route = useRoute()
const timeZone = clinicTimeZone()
/** Résultat de l'écran précédent (« Le brouillon de devis a été supprimé. »), lu une seule fois. */
const flash = takeSalesFlash()

const presetPatient = (() => {
  const value = route.query['patient']
  return typeof value === 'string' && isUlid(value) ? value : null
})()

const status = ref<string | null>(null)
const page = ref(1)
const patientId = ref<string | null>(presetPatient)
const patient = shallowRef<Patient | null>(null)

const canSearchPatients = computed(
  () => canOnScreen('patient.read') && moduleOpenOnScreen('patients'),
)

const statusFilter = computed<QuotesStatus | null>(
  () => STATUSES.find((candidate) => candidate === status.value) ?? null,
)
const statusOptions = STATUSES.map((value) => ({ value, label: quoteStatusLabel(value) }))

const read = useServerRead<QuotePage>(
  () => listQuotes({ status: statusFilter.value, patientId: patientId.value, page: page.value }),
  { isEmpty: (result) => result.data.length === 0 },
)

watch([statusFilter, patientId], () => {
  page.value = 1
  void read.reload()
})

watch(
  patientId,
  async (id) => {
    patient.value = null
    if (id === null || !canOnScreen('patient.read')) return
    try {
      const res = await getPatient(id)
      if (res.data.id === id) patient.value = res.data
    } catch {
      patient.value = null
    }
  },
  { immediate: true },
)

async function searchPatientOptions(query: string): Promise<ComboboxSearchResult> {
  const res = await searchPatients(query, 1, { includeLocal: true })
  const options: ComboboxOption[] = res.data.data.map((summary) => ({
    value: summary.id,
    label: patientDisplayName(summary.last_name, summary.first_names),
    description: `Dossier ${summary.record_number}`,
  }))
  return res.data.meta.last_page > 1
    ? { options, notice: 'D’autres patients correspondent : précisez la recherche.' }
    : options
}

function goToPage(next: number): void {
  page.value = next
  void read.reload()
}

const canCreate = computed(() => canOnScreen('invoice.create'))
const result = computed(() => read.data.value)
const shown = computed(() => result.value?.data ?? [])

function statusTone(effectiveStatus: QuotesStatus): ChipTone {
  switch (effectiveStatus) {
    case 'ACCEPTED':
    case 'CONVERTED':
      return 'success'
    case 'ISSUED':
      return 'gold'
    case 'EXPIRED':
    case 'DECLINED':
      return 'warning'
    default:
      return 'neutral'
  }
}

const newQuoteLink = computed(() =>
  patientId.value === null
    ? { name: 'devis-nouveau' }
    : { name: 'devis-nouveau', query: { patient: patientId.value } },
)
</script>

<template>
  <section aria-labelledby="titre-devis" class="page-stack max-w-3xl">
    <PageHeader
      title-id="titre-devis"
      title="Devis"
      icon="clipboard"
      subtitle="Proposition remise au client : ne vaut pas facture, n’enregistre aucun règlement et ne réserve aucun article."
      :back="{ to: { name: 'ventes' }, label: 'Ventes et caisse' }"
    >
      <template v-if="canCreate" #actions>
        <LinkButton :to="newQuoteLink" variant="primary">
          <AppIcon name="plus" :size="18" />
          Nouveau devis
        </LinkButton>
      </template>
    </PageHeader>

    <StateMessage v-if="flash" state="success" :title="flash" />

    <form
      role="search"
      aria-label="Filtrer les devis"
      class="card grid gap-4 p-4 sm:grid-cols-2"
      @submit.prevent
    >
      <SelectField
        v-model="status"
        label="État"
        placeholder="Tous les états"
        :options="statusOptions"
        control-id="devis-etat"
      />
      <div v-if="patientId" class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-base break-words">
          Patient :
          <strong>{{
            patient === null
              ? 'dossier sélectionné'
              : `${patientDisplayName(patient.last_name, patient.first_names)} (dossier ${patient.record_number})`
          }}</strong>
        </p>
        <AppButton variant="ghost" @click="patientId = null">Tous les destinataires</AppButton>
      </div>
      <div v-else-if="canSearchPatients">
        <ComboboxField
          v-model="patientId"
          label="Filtrer par patient"
          hint="Nom, téléphone ou numéro de dossier (2 caractères au moins)."
          :search="searchPatientOptions"
          control-id="devis-patient"
          highlight-first
          unavailable-text="Recherche serveur indisponible."
        />
      </div>
    </form>

    <SalesReadMessage
      v-if="read.state.value !== 'ready' && read.state.value !== 'empty'"
      :state="read.state.value"
      subject="les devis"
      :error="read.error.value"
      @retry="read.reload()"
    />

    <StateMessage v-else-if="read.state.value === 'empty'" state="empty" title="Aucun devis">
      Le serveur n’a aucun devis pour ces critères.
    </StateMessage>

    <template v-else-if="result !== null">
      <ul class="space-y-3">
        <li
          v-for="quote in shown"
          :key="quote.id"
          class="space-y-1 rounded-xl border border-line bg-surface p-4 shadow-card"
        >
          <p class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <RouterLink
              :to="{ name: 'devis-detail', params: { id: quote.id } }"
              class="inline-flex min-h-11 items-center font-semibold break-words text-primary underline underline-offset-4 hover:decoration-gold"
              >{{ quote.number ?? 'Brouillon sans numéro' }}</RouterLink
            >
            <StatusChip :tone="statusTone(quote.effective_status)">
              <span aria-hidden="true">{{ quoteStatusSymbol(quote.effective_status) }}</span>
              {{ quoteStatusLabel(quote.effective_status) }}
            </StatusChip>
          </p>
          <p class="text-base break-words">{{ recipientLabel(quote.recipient) }}</p>
          <p class="text-sm text-muted">
            <template v-if="quote.issued_at === null">Non émis</template>
            <template v-else
              >Émis le {{ formatInstantFr(quote.issued_at) }} · révision
              {{ quote.current_revision }}</template
            >
            <template v-if="quote.valid_until">
              · valable jusqu’au {{ formatDateFr(quote.valid_until) }}</template
            >
          </p>
          <p class="text-base">
            Total proposé : <span class="tabular-nums">{{ formatMoney(quote.total_gross) }}</span>
          </p>
        </li>
      </ul>

      <PaginationControls
        :current-page="result.meta.current_page"
        :last-page="result.meta.last_page"
        :total="result.meta.total"
        label="Pagination des devis"
        unit="devis"
        @page="goToPage"
      />

      <FreshnessNote
        v-if="read.freshness.value"
        :freshness="read.freshness.value"
        :time-zone="timeZone"
      />
    </template>
  </section>
</template>
