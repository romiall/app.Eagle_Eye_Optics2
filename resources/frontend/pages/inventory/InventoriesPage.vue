<script setup lang="ts">
/**
 * Inventaires (L1D02, EE026, EE030, AT30), module « stock », EN LIGNE, droit `stock.inventory` :
 *  - Si un inventaire est déjà en cours (ouvert ou en attente de validation), une carte mise en avant
 *    permet de le reprendre immédiatement en 1 clic ;
 *  - L'emplacement est pré-sélectionné automatiquement lorsqu'il est unique (comme « Emplacement principal »)
 *    et la référence du jour est déjà prête : démarrer un inventaire prend 1 seul clic.
 */
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { clinicTimeZone, clinicToday, formatInstantFr } from '@/app/clinicTime'
import { listStockLocations } from '@/app/services/billing'
import type { MutationOutcome } from '@/app/services/mutations'
import { listInventoryCounts } from '@/app/services/purchasing'
import { revalidateSession } from '@/app/session'
import ErrorSummary, { type FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextField from '@/components/form/TextField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import type {
  InventoryCountPage,
  InventoryCountResponse,
  StockLocation,
} from '@/domain/contracts/generated'
import {
  defaultInventoryReference,
  INVENTORY_REFERENCE_MAX,
  INVENTORY_STATUS_LABELS,
  validateOpenInventory,
} from '@/domain/inventory/counting'
import { formatMoney } from '@/domain/values/money'
import CommandFailure from '@/pages/purchasing/CommandFailure.vue'
import { setSalesFlash, takeSalesFlash } from '@/pages/sales/flash'
import SalesReadMessage from '@/pages/sales/SalesReadMessage.vue'
import { useStockCommand } from '@/pages/stock/useStockCommand'
import { useServerRead } from '@/pages/today/useServerRead'

const router = useRouter()
const timeZone = clinicTimeZone()
const notice = ref<string | null>(takeSalesFlash())
const status = ref<string | null>(null)
const page = ref(1)
const read = useServerRead<InventoryCountPage>(
  () => listInventoryCounts({ status: status.value, page: page.value }),
  { isEmpty: (result) => result.data.length === 0 },
)
const result = computed(() => read.data.value)
const locationRead = useServerRead<StockLocation[]>(listStockLocations)
const locationOptions = computed(() =>
  (locationRead.data.value ?? []).map((location) => ({
    value: location.id,
    label: `${location.name} (${location.code})`,
  })),
)

const activeCount = computed(
  () =>
    (result.value?.data ?? []).find(
      (entry) => entry.status === 'OPEN' || entry.status === 'COUNTED',
    ) ?? null,
)

const statusOptions = [
  { value: '', label: 'Tous' },
  { value: 'OPEN', label: 'Ouverts' },
  { value: 'COUNTED', label: 'Comptés, à valider' },
  { value: 'VALIDATED', label: 'Validés' },
  { value: 'ABANDONED', label: 'Abandonnés' },
]

function setStatus(value: string | null): void {
  status.value = value === '' ? null : value
  page.value = 1
  void read.reload()
}

function goToPage(next: number): void {
  page.value = next
  void read.reload()
}

// --- Ouverture ------------------------------------------------------------------------------------------------

const command = useStockCommand('')
const { mutation } = command
const saving = computed(() => mutation.state.value === 'saving')
const locationId = ref<string | null>(null)
const reference = ref(defaultInventoryReference(clinicToday().toString()))
const errors = ref<{ locationId?: string; reference?: string; general?: string }>({})
const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)

// Pré-sélectionne automatiquement l'unique emplacement actif du cabinet (évite une sélection inutile).
watch(
  locationOptions,
  (options) => {
    if (locationId.value === null && options.length === 1) {
      locationId.value = options[0]?.value ?? null
      if (errors.value.locationId !== undefined) {
        const rest = { ...errors.value }
        delete rest.locationId
        errors.value = rest
      }
    }
  },
  { immediate: true },
)

const summary = computed<FieldErrorItem[]>(() => {
  const items: FieldErrorItem[] = []
  if (errors.value.general !== undefined) {
    items.push({ fieldId: 'inventaire-emplacement', message: errors.value.general })
  }
  if (errors.value.locationId !== undefined) {
    items.push({ fieldId: 'inventaire-emplacement', message: errors.value.locationId })
  }
  if (errors.value.reference !== undefined) {
    items.push({ fieldId: 'inventaire-reference', message: errors.value.reference })
  }
  return items
})

async function afterOpen(outcome: MutationOutcome): Promise<void> {
  switch (outcome.kind) {
    case 'synced': {
      const opened = (outcome.result as InventoryCountResponse).data
      mutation.reset()
      setSalesFlash(
        `Inventaire ouvert : ${opened.line_count} ligne${opened.line_count > 1 ? 's' : ''} à compter, théorique figé.`,
      )
      await router.push({ name: 'inventory', params: { id: opened.id } })
      return
    }
    case 'refused':
    case 'conflict': {
      const next: { locationId?: string; reference?: string; general?: string } = {}
      const fields = command.fields.value
      if (fields['location_id'] !== undefined) next.locationId = fields['location_id']
      if (fields['reference'] !== undefined) next.reference = fields['reference']
      if (Object.keys(next).length === 0)
        next.general = command.message.value ?? 'Ouverture refusée.'
      errors.value = next
      await summaryBox.value?.focus()
      return
    }
    case 'session-expired':
      void revalidateSession().catch(() => undefined)
      return
    default:
      return
  }
}

async function openInventory(): Promise<void> {
  if (saving.value) return
  notice.value = null
  const checked = validateOpenInventory({
    locationId: locationId.value,
    reference: reference.value,
  })
  errors.value = checked.errors
  if (checked.request === null) {
    await summaryBox.value?.focus()
    return
  }
  await afterOpen(
    await command.send({
      name: 'OpenInventoryCount',
      route: { method: 'POST', path: '/inventory-counts' },
      payload: checked.request,
    }),
  )
}

async function retry(): Promise<void> {
  if (saving.value) return
  await afterOpen(await command.retry())
}
</script>

<template>
  <section aria-labelledby="titre-inventaires" class="max-w-3xl space-y-6">
    <PageHeader
      title-id="titre-inventaires"
      eyebrow="Stock et achats"
      title="Inventaires"
      subtitle="Ouvrir un inventaire ne change rien au stock : vous comptez chaque produit un à un, puis vous clôturez pour appliquer les écarts."
      icon="clipboard"
      :back="{ to: { name: 'stock' }, label: 'Retour au stock' }"
    />

    <StateMessage v-if="notice" state="success" :title="notice" />

    <!-- Inventaire déjà en cours : accès direct immédiat -->
    <section
      v-if="activeCount"
      aria-labelledby="titre-inventaire-en-cours"
      class="space-y-3 rounded-xl border-2 border-primary bg-surface p-4 shadow-card sm:p-5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 id="titre-inventaire-en-cours" class="text-lg font-semibold text-ink">
          Inventaire en cours : {{ activeCount.reference }}
        </h2>
        <StatusChip :tone="activeCount.status === 'OPEN' ? 'info' : 'gold'">
          {{ INVENTORY_STATUS_LABELS[activeCount.status] ?? activeCount.status }}
        </StatusChip>
      </div>
      <p class="text-sm text-muted">
        {{ activeCount.location_name }} · {{ activeCount.counted_lines }} produit{{
          activeCount.counted_lines > 1 ? 's' : ''
        }}
        compté{{ activeCount.counted_lines > 1 ? 's' : '' }} sur {{ activeCount.line_count }}
        <template v-if="activeCount.variance_lines > 0">
          · {{ activeCount.variance_lines }} écart{{
            activeCount.variance_lines > 1 ? 's' : ''
          }}</template
        >
      </p>
      <LinkButton :to="{ name: 'inventory', params: { id: activeCount.id } }" variant="primary">{{
        activeCount.status === 'OPEN' ? 'Reprendre le comptage' : 'Valider l’inventaire'
      }}</LinkButton>
    </section>

    <section aria-labelledby="titre-ouvrir-inventaire" class="card space-y-4 p-4 sm:p-5">
      <div>
        <h2 id="titre-ouvrir-inventaire" class="text-lg font-semibold">Ouvrir un inventaire</h2>
        <p class="text-sm text-muted">
          Le stock théorique actuel est figé au démarrage ; vous pourrez ensuite faire défiler
          chaque produit pour le compter.
        </p>
      </div>
      <form
        novalidate
        class="space-y-4"
        aria-labelledby="titre-ouvrir-inventaire"
        @submit.prevent="openInventory"
      >
        <ErrorSummary ref="summaryBox" :errors="summary" />
        <CommandFailure
          :state="mutation.state.value"
          :message="null"
          :failure-message="mutation.failureMessage.value"
          :saving="saving"
          @retry="retry"
        />
        <div class="grid gap-3 sm:grid-cols-2">
          <SelectField
            v-model="locationId"
            label="Emplacement à inventorier"
            :options="locationOptions"
            placeholder="Choisir l’emplacement"
            control-id="inventaire-emplacement"
            :error="errors.locationId ?? null"
            :disabled="saving"
            required
          />
          <TextField
            v-model="reference"
            label="Référence de l’inventaire"
            hint="Pré-remplie à la date du jour."
            :maxlength="INVENTORY_REFERENCE_MAX"
            control-id="inventaire-reference"
            :error="errors.reference ?? null"
            :disabled="saving"
            required
          />
        </div>
        <AppButton
          type="submit"
          :pending="saving"
          pending-label="Ouverture en cours…"
          :disabled="locationRead.state.value === 'loading'"
          >Ouvrir l’inventaire</AppButton
        >
      </form>
    </section>

    <section aria-labelledby="titre-liste-inventaires" class="space-y-3">
      <h2 id="titre-liste-inventaires" class="text-lg font-semibold">Historique des inventaires</h2>
      <SelectField
        :model-value="status ?? ''"
        label="Afficher"
        :options="statusOptions"
        control-id="inventaires-statut"
        @update:model-value="setStatus"
      />
      <SalesReadMessage
        v-if="read.state.value !== 'ready' && read.state.value !== 'empty'"
        :state="read.state.value"
        subject="les inventaires"
        :error="read.error.value"
        @retry="read.reload()"
      />
      <StateMessage v-else-if="read.state.value === 'empty'" state="empty" title="Aucun inventaire">
        Aucun inventaire ne correspond : ouvrez-en un ci-dessus.
      </StateMessage>
      <template v-else-if="result !== null">
        <ul class="space-y-3">
          <li
            v-for="count in result.data"
            :key="count.id"
            class="space-y-1.5 rounded-xl border border-line bg-surface p-4 shadow-card"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="font-semibold break-words">
                {{ count.reference }} · {{ count.location_name }}
              </p>
              <StatusChip
                :tone="
                  count.status === 'VALIDATED'
                    ? 'success'
                    : count.status === 'OPEN'
                      ? 'info'
                      : count.status === 'COUNTED'
                        ? 'gold'
                        : 'neutral'
                "
              >
                {{ INVENTORY_STATUS_LABELS[count.status] ?? count.status }}
              </StatusChip>
            </div>
            <p class="text-sm text-muted break-words">
              Figé le {{ formatInstantFr(count.snapshot_at) }} · {{ count.counted_lines }} produit{{
                count.counted_lines > 1 ? 's' : ''
              }}
              compté{{ count.counted_lines > 1 ? 's' : '' }} sur {{ count.line_count }}
            </p>
            <p class="text-sm">
              {{ count.variance_lines }} écart{{ count.variance_lines > 1 ? 's' : '' }}
              <template v-if="count.variance_value_known !== null">
                · valeur au coût connu :
                <strong>{{ formatMoney(count.variance_value_known) }}</strong>
                <template v-if="(count.unknown_cost_lines ?? 0) > 0">
                  · {{ count.unknown_cost_lines }} écart{{
                    (count.unknown_cost_lines ?? 0) > 1 ? 's' : ''
                  }}
                  à coût inconnu
                </template>
              </template>
            </p>
            <LinkButton
              :to="{ name: 'inventory', params: { id: count.id } }"
              variant="secondary"
              :accessible-name="`Ouvrir l’inventaire ${count.reference}`"
              >{{
                count.status === 'OPEN' || count.status === 'COUNTED' ? 'Continuer' : 'Voir'
              }}</LinkButton
            >
          </li>
        </ul>
        <PaginationControls
          :current-page="result.meta.current_page"
          :last-page="result.meta.last_page"
          :total="result.meta.total"
          label="Pagination des inventaires"
          unit="inventaires"
          @page="goToPage"
        />
        <FreshnessNote
          v-if="read.freshness.value"
          :freshness="read.freshness.value"
          :time-zone="timeZone"
        />
      </template>
    </section>
  </section>
</template>
