<script setup lang="ts">
/**
 * Liste des factures (B02, B03) : les plus récentes d'abord, 25 par page, avec le reste à encaisser
 * projeté par le serveur et l'identité de base du patient de chaque facture (dossier, nom, prénoms).
 * Filtres, tous appliqués PAR LE SERVEUR sur toutes les pages : état (brouillons, émises, abandonnés),
 * patient (`?patient=<identifiant>` depuis sa fiche ou recherche directe) et jour d'émission (jour civil
 * du cabinet, jamais un minuit UTC). Une liste qui n'a pas pu être lue est « indisponible », jamais
 * « aucune facture ». Cartes plutôt qu'un tableau large : rien ne déborde à 360 px.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import { clinicTimeZone, formatInstantFr } from '@/app/clinicTime'
import { listInvoices } from '@/app/services/billing'
import { getPatient, searchPatients } from '@/app/services/patients'
import { canOnScreen, moduleOpenOnScreen } from '@/app/session'
import MoneyWorkspaceLayout from '@/components/cash/MoneyWorkspaceLayout.vue'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import ComboboxField, {
  type ComboboxOption,
  type ComboboxSearchResult,
} from '@/components/form/ComboboxField.vue'
import DateField from '@/components/form/DateField.vue'
import SelectField from '@/components/form/SelectField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import type { InvoicePage, InvoiceSummary, Patient } from '@/domain/contracts/generated'
import { patientDisplayName } from '@/domain/patients/identity'
import { isUlid } from '@/domain/values/ulid'
import { useServerRead } from '@/pages/today/useServerRead'

import { formatMoney, invoiceStatusLabel, invoiceStatusSymbol } from './format'
import SalesReadMessage from './SalesReadMessage.vue'

type StatusFilter = 'DRAFT' | 'ISSUED' | 'ABANDONED' | null

const route = useRoute()
const timeZone = clinicTimeZone()

const presetPatient = (() => {
  const value = route.query['patient']
  return typeof value === 'string' && isUlid(value) ? value : null
})()

const status = ref<string | null>(null)
const page = ref(1)
const patientId = ref<string | null>(presetPatient)
const issuedOn = ref<string | null>(null)
const onlyWithBalance = ref(false)
const patient = shallowRef<Patient | null>(null)

const canSearchPatients = computed(
  () => canOnScreen('patient.read') && moduleOpenOnScreen('patients'),
)

const statusFilter = computed<StatusFilter>(() =>
  status.value === 'DRAFT' || status.value === 'ISSUED' || status.value === 'ABANDONED'
    ? status.value
    : null,
)
const statusOptions = [
  { value: 'DRAFT', label: 'Brouillons' },
  { value: 'ISSUED', label: 'Émises' },
  { value: 'ABANDONED', label: 'Brouillons abandonnés' },
]

/** Jour d'émission : un jour civil complet, sinon aucun filtre (le champ dit lui-même une saisie invalide). */
const dayFilter = computed(() =>
  issuedOn.value !== null && /^\d{4}-\d{2}-\d{2}$/.test(issuedOn.value) ? issuedOn.value : null,
)

watch(onlyWithBalance, (checked) => {
  if (checked && status.value !== 'ISSUED') status.value = 'ISSUED'
})
watch(status, (next) => {
  if (next !== 'ISSUED' && onlyWithBalance.value) onlyWithBalance.value = false
})

const read = useServerRead<InvoicePage>(
  () =>
    listInvoices({
      status: statusFilter.value,
      patientId: patientId.value,
      issuedOn: dayFilter.value,
      page: page.value,
    }),
  { isEmpty: (result) => result.data.length === 0 },
)

watch([statusFilter, patientId, dayFilter], () => {
  page.value = 1
  void read.reload()
})

watch(
  patientId,
  async (id) => {
    patient.value = null
    if (id === null || !canOnScreen('patient.read')) return
    try {
      const result = await getPatient(id)
      if (result.data.id === id) patient.value = result.data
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

const canCreate = computed(() => canOnScreen('invoice.create') || canOnScreen('exam_fee.collect'))
const canCollect = computed(() => canOnScreen('payment.collect') || canOnScreen('exam_fee.collect'))
const canCorrect = computed(
  () =>
    canOnScreen('payment.reverse') ||
    canOnScreen('credit_note.issue') ||
    canOnScreen('refund.execute') ||
    (canOnScreen('approval.request') && moduleOpenOnScreen('settings')),
)
const result = computed(() => read.data.value)
const shown = computed(() => {
  const rows = result.value?.data ?? []
  if (!onlyWithBalance.value) return rows
  return rows.filter((invoice) => invoice.status === 'ISSUED' && invoice.balance_due > 0)
})

function statusTone(invoiceStatus: InvoiceSummary['status']): ChipTone {
  if (invoiceStatus === 'ISSUED') return 'success'
  if (invoiceStatus === 'ABANDONED') return 'warning'
  return 'neutral'
}

/** Acheteur d'une ligne : patient (identité de base) ou client ponctuel. */
function rowPatient(invoice: InvoiceSummary): string | null {
  if (invoice.patient !== null) {
    return `${patientDisplayName(invoice.patient.last_name, invoice.patient.first_names)} · dossier ${invoice.patient.record_number}`
  }
  if (invoice.walk_in_customer_name) {
    const phone = invoice.walk_in_customer_phone ? ` · ${invoice.walk_in_customer_phone}` : ''
    return `Client ponctuel · ${invoice.walk_in_customer_name}${phone}`
  }
  return null
}

const newInvoiceLink = computed(() =>
  patientId.value === null
    ? { name: 'facture-nouvelle' }
    : { name: 'facture-nouvelle', query: { patient: patientId.value } },
)

function collectedAmount(invoice: InvoiceSummary): number {
  return Math.max(0, invoice.total_gross - Math.max(0, invoice.balance_due))
}

function clearPatient(): void {
  patientId.value = null
}
</script>

<template>
  <MoneyWorkspaceLayout>
    <section aria-labelledby="titre-factures" class="page-stack max-w-3xl">
      <PageHeader
        title-id="titre-factures"
        title="Ventes"
        subtitle="Ventes récentes, encaissements à terminer et pièces à imprimer ou corriger."
        icon="file"
      >
        <template v-if="canCreate" #actions>
          <LinkButton :to="newInvoiceLink" variant="primary">
            <AppIcon name="file-plus" :size="18" />
            Nouvelle vente
          </LinkButton>
        </template>
      </PageHeader>

      <form
        role="search"
        aria-label="Filtrer les factures"
        class="card grid gap-4 p-4 sm:grid-cols-2"
        @submit.prevent
      >
        <SelectField
          v-model="status"
          label="État"
          placeholder="Tous les états"
          :options="statusOptions"
          control-id="factures-etat"
        />
        <DateField
          v-model="issuedOn"
          label="Jour d’émission"
          hint="Factures émises ce jour-là (jour du cabinet), sur toutes les pages."
          control-id="factures-date"
        />
        <div
          v-if="patientId"
          class="flex flex-wrap items-center justify-between gap-2 sm:col-span-2"
        >
          <p class="text-base break-words">
            Patient :
            <strong>{{
              patient === null
                ? 'dossier sélectionné'
                : `${patientDisplayName(patient.last_name, patient.first_names)} (dossier ${patient.record_number})`
            }}</strong>
          </p>
          <AppButton variant="ghost" @click="clearPatient">Tous les patients</AppButton>
        </div>
        <div v-else-if="canSearchPatients" class="sm:col-span-2">
          <ComboboxField
            v-model="patientId"
            label="Filtrer par patient"
            hint="Nom, téléphone ou numéro de dossier (2 caractères au moins)."
            :search="searchPatientOptions"
            control-id="factures-patient"
            highlight-first
            unavailable-text="Recherche serveur indisponible."
          />
        </div>
        <div class="sm:col-span-2">
          <label class="inline-flex min-h-11 items-center gap-3 text-base text-ink">
            <input v-model="onlyWithBalance" type="checkbox" class="size-5 accent-primary" />
            Uniquement avec reste à encaisser
          </label>
        </div>
      </form>

      <SalesReadMessage
        v-if="read.state.value !== 'ready' && read.state.value !== 'empty'"
        :state="read.state.value"
        subject="les factures"
        :error="read.error.value"
        @retry="read.reload()"
      />

      <StateMessage
        v-else-if="read.state.value === 'empty' || shown.length === 0"
        state="empty"
        title="Aucune facture"
      >
        <template v-if="onlyWithBalance">
          Aucune facture émise avec reste à encaisser supérieur à 0 FCFA dans ces résultats.
        </template>
        <template v-else>Le serveur n’a aucune facture pour ces critères.</template>
      </StateMessage>

      <template v-else-if="result !== null">
        <ul class="space-y-3">
          <li
            v-for="invoice in shown"
            :key="invoice.id"
            class="space-y-1 rounded-xl border border-line bg-surface p-4 shadow-card"
          >
            <p class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <RouterLink
                :to="{ name: 'facture', params: { id: invoice.id } }"
                class="inline-flex min-h-11 items-center font-semibold break-words text-primary underline underline-offset-4 hover:decoration-gold"
                >{{ invoice.number ?? 'Brouillon sans numéro' }}</RouterLink
              >
              <StatusChip :tone="statusTone(invoice.status)">
                <span aria-hidden="true">{{ invoiceStatusSymbol(invoice.status) }}</span>
                {{ invoiceStatusLabel(invoice.status) }}
              </StatusChip>
            </p>
            <p v-if="rowPatient(invoice)" class="text-base break-words">
              {{ rowPatient(invoice) }}
            </p>
            <p class="text-sm text-muted">
              {{
                invoice.issued_at === null
                  ? 'Non émise'
                  : `Émise le ${formatInstantFr(invoice.issued_at)}`
              }}
            </p>
            <p class="text-base">
              Total : <strong class="tabular-nums">{{ formatMoney(invoice.total_gross) }}</strong>
              <template v-if="invoice.status === 'ISSUED'">
                · encaissé :
                <span class="tabular-nums">{{ formatMoney(collectedAmount(invoice)) }}</span>
                · reste à encaisser :
                <strong
                  class="tabular-nums"
                  :class="invoice.balance_due > 0 ? 'text-danger' : 'text-accent'"
                  >{{ formatMoney(Math.max(0, invoice.balance_due)) }}</strong
                >
              </template>
            </p>
            <div class="flex flex-wrap gap-2 pt-2">
              <LinkButton
                v-if="invoice.status === 'ISSUED' && invoice.balance_due > 0 && canCollect"
                :to="{ name: 'facture', params: { id: invoice.id }, hash: '#encaisser' }"
                variant="primary"
                size="sm"
              >
                Encaisser le reste
              </LinkButton>
              <LinkButton
                :to="{ name: 'facture', params: { id: invoice.id } }"
                variant="secondary"
                size="sm"
              >
                {{ invoice.status === 'DRAFT' ? 'Continuer le brouillon' : 'Ouvrir / Imprimer' }}
              </LinkButton>
              <LinkButton
                v-if="invoice.status === 'ISSUED' && canCorrect"
                :to="{ name: 'facture', params: { id: invoice.id }, hash: '#corriger-paiement' }"
                variant="ghost"
                size="sm"
              >
                Corriger ou rembourser
              </LinkButton>
            </div>
          </li>
        </ul>

        <PaginationControls
          :current-page="result.meta.current_page"
          :last-page="result.meta.last_page"
          :total="result.meta.total"
          label="Pagination des factures"
          unit="factures"
          @page="goToPage"
        />

        <FreshnessNote
          v-if="read.freshness.value"
          :freshness="read.freshness.value"
          :time-zone="timeZone"
        />
      </template>
    </section>
  </MoneyWorkspaceLayout>
</template>
