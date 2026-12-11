<script setup lang="ts">
/**
 * Catalogue produits (B01), gérante (`catalog.manage`), EN LIGNE :
 *  - Chaque ligne produit est entièrement cliquable pour ouvrir immédiatement sa fiche ;
 *  - Les articles gérés en stock affichent directement leur quantité disponible et permettent de
 *    renseigner ou modifier le stock depuis la fiche produit (à la création comme à la modification) ;
 *  - Prend en charge `?article=<id>` pour ouvrir directement un produit depuis l'écran Stock.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { clinicTimeZone } from '@/app/clinicTime'
import { listStockLocations, listTaxRules, searchCatalog } from '@/app/services/billing'
import { canOnScreen, moduleOpenOnScreen } from '@/app/session'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import TextField from '@/components/form/TextField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import { categoryLabel, stockModeLabel } from '@/domain/billing/catalog'
import type {
  CatalogItem,
  CatalogPage as CatalogPageResponse,
  StockAvailability,
  StockLocation,
  TaxRule,
} from '@/domain/contracts/generated'
import { stockUnits, totalAvailableOf } from '@/domain/inventory/quickStock'
import { loadAllStockAvailability } from '@/pages/purchasing/useCatalogItems'
import { useServerRead } from '@/pages/today/useServerRead'

import CatalogItemForm from './CatalogItemForm.vue'
import { formatMoney, quantityLabel, unitLabel } from './format'
import SalesReadMessage from './SalesReadMessage.vue'

const route = useRoute()
const router = useRouter()
const backToSales = computed(() =>
  router.hasRoute('sales') ? { to: { name: 'sales' }, label: 'Ventes et caisse' } : undefined,
)
const timeZone = clinicTimeZone()
const query = ref('')
const appliedQuery = ref('')
const page = ref(1)
const queryError = ref<string | null>(null)
const statusFilter = ref<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL')
const categoryFilter = ref<string | null>(null)

const canReadStock = computed(() => canOnScreen('stock.read') && moduleOpenOnScreen('stock'))

const read = useServerRead<CatalogPageResponse>(
  () => searchCatalog(appliedQuery.value, page.value, { includeInactive: true }),
  { isEmpty: (result) => result.data.length === 0 },
)
const rules = useServerRead<TaxRule[]>(() => listTaxRules())
const stockRead = useServerRead<StockAvailability[]>(() => loadAllStockAvailability(), {
  lazy: !canReadStock.value,
})
const locationRead = useServerRead<StockLocation[]>(listStockLocations, {
  lazy: !canReadStock.value,
})
if (canReadStock.value) {
  void stockRead.reload()
  void locationRead.reload()
}

/** Article en cours de modification (identifiant), « nouveau », ou rien. */
const editing = ref<string | 'new' | null>(
  typeof route.query['article'] === 'string' ? route.query['article'] : null,
)
const notice = ref<string | null>(null)
const withCost = computed(() => canOnScreen('catalog.purchase_cost.read'))
const result = computed(() => read.data.value)
const taxRules = computed(() => rules.data.value ?? [])
const stockLocations = computed(() => locationRead.data.value ?? [])

const positionsByItem = computed(() => {
  const map = new Map<string, StockAvailability[]>()
  for (const pos of stockRead.data.value ?? []) {
    const list = map.get(pos.item_id) ?? []
    list.push(pos)
    map.set(pos.item_id, list)
  }
  return map
})

watch(
  () => route.query['article'],
  (article) => {
    if (typeof article === 'string' && article !== '') {
      editing.value = article
    }
  },
)

const pageCategories = computed(() => [
  ...new Set((result.value?.data ?? []).map((item) => item.category_code)),
])
const filteredItems = computed(() =>
  (result.value?.data ?? []).filter((item) => {
    if (statusFilter.value === 'ACTIVE' && !item.active) return false
    if (statusFilter.value === 'INACTIVE' && item.active) return false
    if (categoryFilter.value !== null && item.category_code !== categoryFilter.value) return false
    return true
  }),
)
const hasQuickFilters = computed(
  () => statusFilter.value !== 'ALL' || categoryFilter.value !== null,
)
/** Version actuelle de l'article modifié, relue après un conflit. */
const latest = shallowRef<CatalogItem | null>(null)

function stockPositionsOf(itemId: string): StockAvailability[] {
  return positionsByItem.value.get(itemId) ?? []
}

function stockBadgeOf(item: CatalogItem): {
  tone: 'danger' | 'warning' | 'success'
  label: string
} {
  const available = totalAvailableOf(stockPositionsOf(item.id))
  const units = stockUnits(available)
  if (units <= 0n) return { tone: 'danger', label: 'En stock : 0' }
  if (item.low_stock_threshold !== null && units <= stockUnits(item.low_stock_threshold)) {
    return { tone: 'warning', label: `Stock bas : ${quantityLabel(available)}` }
  }
  return { tone: 'success', label: `En stock : ${quantityLabel(available)}` }
}

function resetQuickFilters(): void {
  statusFilter.value = 'ALL'
  categoryFilter.value = null
}

function ruleLabel(id: string | null): string {
  if (id === null) return 'Aucune règle fiscale'
  const rule = taxRules.value.find((candidate) => candidate.id === id)
  return rule === undefined ? 'Règle fiscale (non lue)' : `${rule.label} (${rule.code})`
}

function applySearch(): void {
  const text = query.value.trim()
  if (text !== '' && text.length < 2) {
    queryError.value = 'La recherche demande 2 caractères au moins.'
    return
  }
  queryError.value = null
  appliedQuery.value = text
  page.value = 1
  resetQuickFilters()
  void read.reload()
}

function goToPage(next: number): void {
  page.value = next
  resetQuickFilters()
  void read.reload()
}

function edit(target: string | 'new'): void {
  notice.value = null
  latest.value = null
  editing.value = target
}

function onSaved(item: CatalogItem, stockUpdated: boolean): void {
  editing.value = null
  latest.value = null
  notice.value = stockUpdated
    ? `Article ${item.reference} enregistré et stock mis à jour sur le serveur.`
    : `Article ${item.reference} enregistré sur le serveur.`
  void read.reload()
  if (canReadStock.value) void stockRead.reload()
}

async function onReload(): Promise<void> {
  await read.reload()
  const id = editing.value
  latest.value =
    id === null || id === 'new'
      ? null
      : (read.data.value?.data.find((item) => item.id === id) ?? null)
}
</script>

<template>
  <section aria-labelledby="titre-catalogue" class="max-w-3xl space-y-6">
    <PageHeader
      title-id="titre-catalogue"
      eyebrow="Ventes et caisse"
      title="Catalogue"
      subtitle="Cliquez sur un produit pour modifier sa fiche ou mettre à jour sa quantité en stock."
      icon="tag"
      :back="backToSales"
    >
      <template #actions>
        <LinkButton v-if="canReadStock" :to="{ name: 'stock' }" variant="ghost">Stock</LinkButton>
        <LinkButton :to="{ name: 'import-catalogue' }" variant="secondary"
          >Importer un fichier CSV</LinkButton
        >
        <AppButton v-if="editing !== 'new'" variant="primary" @click="edit('new')"
          >Nouvel article</AppButton
        >
      </template>
    </PageHeader>

    <StateMessage v-if="notice" state="success" :title="notice" />

    <CatalogItemForm
      v-if="editing === 'new'"
      key="nouveau"
      :tax-rules="taxRules"
      :stock-locations="stockLocations"
      @saved="onSaved"
      @cancel="editing = null"
    />

    <div class="card space-y-3 p-4">
      <form
        role="search"
        aria-label="Rechercher dans le catalogue"
        class="flex flex-col gap-3 sm:flex-row sm:items-start"
        @submit.prevent="applySearch"
      >
        <div class="grow">
          <TextField
            v-model="query"
            label="Rechercher un article"
            hint="Référence, nom, marque ou modèle (2 caractères au moins) ; vide : tout le catalogue."
            type="search"
            control-id="catalogue-recherche"
            :error="queryError"
          />
        </div>
        <AppButton type="submit" variant="secondary" class="field-action">Rechercher</AppButton>
      </form>

      <div
        v-if="result !== null && result.data.length > 0"
        class="flex flex-wrap items-center gap-2 border-t border-line pt-3"
        role="group"
        aria-label="Filtres rapides de la page affichée"
      >
        <button
          v-for="option in [
            { value: 'ALL' as const, label: 'Tous' },
            { value: 'ACTIVE' as const, label: 'Actifs' },
            { value: 'INACTIVE' as const, label: 'Désactivés' },
          ]"
          :key="option.value"
          type="button"
          :aria-pressed="statusFilter === option.value"
          :class="[
            'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
            statusFilter === option.value
              ? 'border-primary bg-primary text-primary-contrast'
              : 'border-line bg-canvas text-ink hover:bg-surface',
          ]"
          @click="statusFilter = option.value"
        >
          {{ option.label }}
        </button>
        <template v-if="pageCategories.length > 1">
          <span aria-hidden="true" class="mx-1 h-5 w-px bg-line"></span>
          <button
            type="button"
            :aria-pressed="categoryFilter === null"
            :class="[
              'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
              categoryFilter === null
                ? 'border-primary bg-primary-soft text-ink'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="categoryFilter = null"
          >
            Toutes catégories
          </button>
          <button
            v-for="code in pageCategories"
            :key="code"
            type="button"
            :aria-pressed="categoryFilter === code"
            :class="[
              'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
              categoryFilter === code
                ? 'border-primary bg-primary-soft text-ink'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="categoryFilter = code"
          >
            {{ categoryLabel(code) }}
          </button>
        </template>
      </div>
    </div>

    <!-- Une relecture garde la liste affichée (un article en cours de modification n'est jamais
         effacé) ; l'état de la lecture est dit au-dessus. -->
    <SalesReadMessage
      v-if="
        read.state.value !== 'ready' &&
        read.state.value !== 'empty' &&
        !(read.state.value === 'loading' && result !== null)
      "
      :state="read.state.value"
      subject="le catalogue"
      :error="read.error.value"
      @retry="read.reload()"
    />
    <StateMessage v-if="read.state.value === 'empty'" state="empty" title="Aucun article">
      Le serveur n’a aucun article pour cette recherche.
    </StateMessage>

    <template v-else-if="result !== null">
      <StateMessage
        v-if="filteredItems.length === 0 && hasQuickFilters"
        state="empty"
        title="Aucun article sur cette page pour ce filtre"
      >
        Aucun article affiché ne correspond à ce statut ou cette catégorie.
        <template #action>
          <AppButton variant="secondary" @click="resetQuickFilters"
            >Afficher tous les articles de la page</AppButton
          >
        </template>
      </StateMessage>
      <ul v-else class="space-y-3">
        <li
          v-for="item in filteredItems"
          :key="item.id"
          class="rounded-xl border border-line bg-surface shadow-card transition hover:border-primary/60"
        >
          <button
            v-if="editing !== item.id"
            type="button"
            :aria-label="`Modifier ${item.name}`"
            class="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl p-4 text-left transition hover:bg-canvas/60 focus-visible:outline-2 focus-visible:outline-primary"
            @click="edit(item.id)"
          >
            <div class="min-w-0 flex-1 space-y-1.5">
              <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold break-words text-ink group-hover:underline">{{
                    item.name
                  }}</span>
                  <StatusChip :tone="item.active ? 'success' : 'neutral'">
                    {{ item.active ? 'Actif' : 'Désactivé' }}
                  </StatusChip>
                  <StatusChip
                    v-if="canReadStock && item.stock_mode === 'STOCKED'"
                    :tone="stockBadgeOf(item).tone"
                  >
                    {{ stockBadgeOf(item).label }}
                  </StatusChip>
                </div>
                <span class="font-semibold tabular-nums text-ink">{{
                  formatMoney(item.sale_price)
                }}</span>
              </div>
              <p class="text-sm break-words text-muted">
                {{ item.reference }} · {{ categoryLabel(item.category_code) }} ·
                {{ unitLabel(item.unit_code) }} · {{ stockModeLabel(item.stock_mode) }}
              </p>
              <p class="text-sm text-muted">
                {{ ruleLabel(item.tax_rule_id) }}
                <template v-if="withCost && item.purchase_cost !== undefined">
                  · coût d’achat :
                  {{
                    item.purchase_cost === null ? 'inconnu' : formatMoney(item.purchase_cost)
                  }}</template
                >
              </p>
            </div>
            <AppIcon
              name="chevron-right"
              :size="20"
              class="shrink-0 text-muted group-hover:text-primary"
            />
          </button>
          <CatalogItemForm
            v-else
            :key="item.id"
            :item="item"
            :tax-rules="taxRules"
            :latest="latest"
            :stock-positions="stockPositionsOf(item.id)"
            :stock-locations="stockLocations"
            @saved="onSaved"
            @cancel="editing = null"
            @reload="onReload"
          />
        </li>
      </ul>

      <PaginationControls
        :current-page="result.meta.current_page"
        :last-page="result.meta.last_page"
        :total="result.meta.total"
        label="Pagination du catalogue"
        unit="articles"
        :busy="read.state.value === 'loading'"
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
