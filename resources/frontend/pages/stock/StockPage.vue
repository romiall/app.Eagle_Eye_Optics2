<script setup lang="ts">
/**
 * Stock (I00), module « stock », EN LIGNE :
 *  - Vue claire et interactive des produits actifs gérés en stock (les anciens articles désactivés sont
 *    masqués par défaut, consultables sur demande avec leur vrai nom) ;
 *  - Actions directes en haut ET sur chaque ligne produit : « + Approvisionner » (entrée rapide en stock),
 *    « Mettre à jour le stock » (quantité cible directe ou casse), « Fiche produit » et « Historique » ;
 *  - Accès direct à l'inventaire (avec reprise immédiate si un inventaire est en cours) et au catalogue ;
 *  - Import groupé / stock initial CSV replié en bas dès qu'au moins un stock existe.
 */
import { computed, nextTick, ref } from 'vue'
import { RouterLink } from 'vue-router'

import { clinicTimeZone } from '@/app/clinicTime'
import { listStockLocations } from '@/app/services/billing'
import type { MutationOutcome } from '@/app/services/mutations'
import { listInventoryCounts, listSuppliers } from '@/app/services/purchasing'
import { useMutation } from '@/app/services/useMutation'
import { canOnScreen, moduleOpenOnScreen, revalidateSession } from '@/app/session'
import { useUnsavedChangesGuard } from '@/app/unsavedChanges'
import ErrorSummary, { type FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import CheckboxField from '@/components/form/CheckboxField.vue'
import DateField from '@/components/form/DateField.vue'
import DecimalField from '@/components/form/DecimalField.vue'
import MoneyField from '@/components/form/MoneyField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TextField from '@/components/form/TextField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip from '@/components/layout/StatusChip.vue'
import PasswordConfirmDialog from '@/components/session/PasswordConfirmDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import type { ImportProblem } from '@/domain/billing/catalogImport'
import type {
  CatalogItem,
  InventoryCountPage,
  OpeningStockResponse,
  StockAvailability,
  StockLocation,
  Supplier,
} from '@/domain/contracts/generated'
import {
  buildOpeningStockPayload,
  type OpeningLineField,
  type OpeningLineForm,
  openingFieldFromServer,
  REASON_MAX_LENGTH,
  validateOpeningStock,
} from '@/domain/inventory/opening'
import { openingTemplateCsv, readOpeningCsv } from '@/domain/inventory/openingImport'
import {
  isStockableCatalogItem,
  matchesProductSearch,
  stockUnits,
} from '@/domain/inventory/quickStock'
import { currentInstant } from '@/domain/patients/visits'
import { newUlid } from '@/domain/values/ulid'
import { loadAllCatalogItems, loadAllStockAvailability } from '@/pages/purchasing/useCatalogItems'
import { salesFailureView } from '@/pages/sales/failureView'
import { quantityLabel } from '@/pages/sales/format'
import SalesReadMessage from '@/pages/sales/SalesReadMessage.vue'
import { useServerRead } from '@/pages/today/useServerRead'

import StockActionPanel from './StockActionPanel.vue'

interface StockRowView {
  key: string
  itemId: string
  item: CatalogItem | null
  itemName: string
  itemReference: string
  locationId: string | null
  locationName: string
  position: StockAvailability | null
  onHand: string
  reserved: string
  offlineAllocated: string
  centralAvailable: string
  lots: StockAvailability['lots']
  inactive: boolean
  isService: boolean
  trackedInStock: boolean
}

const timeZone = clinicTimeZone()
const canOpen = computed(() => canOnScreen('stock.adjust'))
const canReceive = computed(() => canOnScreen('stock.receive'))
const canInventory = computed(() => canOnScreen('stock.inventory'))
const canCatalog = computed(() => canOnScreen('catalog.manage') && moduleOpenOnScreen('sales'))
const withCost = computed(() => canOnScreen('catalog.purchase_cost.read'))
const canQuickSupply = computed(() => canReceive.value || canOpen.value)

const availabilityRead = useServerRead<StockAvailability[]>(() => loadAllStockAvailability(), {
  isEmpty: (rows) => rows.length === 0,
})
const catalogRead = useServerRead<CatalogItem[]>(() =>
  loadAllCatalogItems(20, { includeInactive: true }),
)
const locationRead = useServerRead<StockLocation[]>(listStockLocations, {
  isEmpty: (list) => list.length === 0,
})
const supplierRead = useServerRead<Supplier[]>(() => listSuppliers(true), {
  lazy: !canReceive.value,
})
if (canReceive.value) void supplierRead.reload()

const activeInventoryRead = useServerRead<InventoryCountPage>(
  () => listInventoryCounts({ status: 'OPEN', page: 1 }),
  { lazy: !canInventory.value },
)
if (canInventory.value) void activeInventoryRead.reload()

const positions = computed(() => availabilityRead.data.value ?? [])
const allItems = computed(() => catalogRead.data.value ?? [])
const items = computed(() => new Map(allItems.value.map((item) => [item.id, item])))
/** Tous les produits actifs gérables en stock (hors prestations pures), même non encore suivis. */
const manageableItems = computed(() =>
  allItems.value
    .filter((item) => isStockableCatalogItem(item))
    .sort((left, right) => left.name.localeCompare(right.name, 'fr')),
)
/** Articles actifs déjà marqués `STOCKED` (pour le stock initial groupé et les compteurs). */
const stockedItems = computed(() =>
  manageableItems.value.filter((item) => item.stock_mode === 'STOCKED'),
)
/** Prestations actives (`SERVICE`), trouvables lors d'une recherche explicite. */
const serviceItems = computed(() =>
  allItems.value
    .filter((item) => item.active && item.category_code === 'SERVICE')
    .sort((left, right) => left.name.localeCompare(right.name, 'fr')),
)
const activeLocations = computed(() => locationRead.data.value ?? [])
const activeSuppliers = computed(() => supplierRead.data.value ?? [])
const locationNames = computed(
  () => new Map(activeLocations.value.map((location) => [location.id, location])),
)
const locations = computed(() =>
  activeLocations.value.map((location) => ({
    value: location.id,
    label: `${location.name} (${location.code})`,
  })),
)
const openInventory = computed(() => activeInventoryRead.data.value?.data[0] ?? null)

function locationName(id: string | null): string {
  if (id === null) return activeLocations.value[0]?.name ?? 'Emplacement principal'
  const location = locationNames.value.get(id)
  return location === undefined ? `Emplacement …${id.slice(-6)}` : location.name
}

// --- Construction de la liste unifiée des produits en stock ----------------------------------------

const allRows = computed<StockRowView[]>(() => {
  const byItem = new Map<string, StockAvailability[]>()
  for (const pos of positions.value) {
    const list = byItem.get(pos.item_id) ?? []
    list.push(pos)
    byItem.set(pos.item_id, list)
  }

  const rows: StockRowView[] = []
  const seenPositions = new Set<string>()

  // 1. Tous les produits actifs du catalogue hors prestations (suivis en stock, sans stock ou sur mesure).
  for (const item of manageableItems.value) {
    const itemPositions = byItem.get(item.id) ?? []
    const trackedInStock = item.stock_mode === 'STOCKED'
    if (itemPositions.length === 0) {
      rows.push({
        key: `empty-${item.id}`,
        itemId: item.id,
        item,
        itemName: item.name,
        itemReference: item.reference,
        locationId: activeLocations.value[0]?.id ?? null,
        locationName: locationName(activeLocations.value[0]?.id ?? null),
        position: null,
        onHand: '0.000',
        reserved: '0.000',
        offlineAllocated: '0.000',
        centralAvailable: '0.000',
        lots: [],
        inactive: false,
        isService: false,
        trackedInStock,
      })
      continue
    }
    for (const pos of itemPositions) {
      seenPositions.add(pos.stock_position_id)
      rows.push({
        key: pos.stock_position_id,
        itemId: item.id,
        item,
        itemName: item.name,
        itemReference: item.reference,
        locationId: pos.location_id,
        locationName: locationName(pos.location_id),
        position: pos,
        onHand: pos.on_hand,
        reserved: pos.reserved,
        offlineAllocated: pos.offline_allocated,
        centralAvailable: pos.central_available,
        lots: pos.lots,
        inactive: false,
        isService: false,
        trackedInStock,
      })
    }
  }

  // 2. Prestations actives : visibles lorsqu'on les cherche explicitement dans la barre de recherche.
  for (const item of serviceItems.value) {
    rows.push({
      key: `service-${item.id}`,
      itemId: item.id,
      item,
      itemName: item.name,
      itemReference: item.reference,
      locationId: null,
      locationName: 'Prestation (sans stock)',
      position: null,
      onHand: '0.000',
      reserved: '0.000',
      offlineAllocated: '0.000',
      centralAvailable: '0.000',
      lots: [],
      inactive: false,
      isService: true,
      trackedInStock: false,
    })
  }

  // 3. Positions d'articles désactivés ou hors catalogue actif (masquées par défaut).
  for (const pos of positions.value) {
    if (seenPositions.has(pos.stock_position_id)) continue
    const item = items.value.get(pos.item_id) ?? null
    rows.push({
      key: pos.stock_position_id,
      itemId: pos.item_id,
      item,
      itemName: item?.name ?? `Article …${pos.item_id.slice(-6)}`,
      itemReference: item?.reference ?? '',
      locationId: pos.location_id,
      locationName: locationName(pos.location_id),
      position: pos,
      onHand: pos.on_hand,
      reserved: pos.reserved,
      offlineAllocated: pos.offline_allocated,
      centralAvailable: pos.central_available,
      lots: pos.lots,
      inactive: true,
      isService: false,
      trackedInStock: true,
    })
  }

  return rows
})

const inactiveCount = computed(() => allRows.value.filter((row) => row.inactive).length)
const availabilityQuery = ref('')
const stockScope = ref<'ALL' | 'TRACKED'>('ALL')
const lowOrZeroOnly = ref(false)
const showInactive = ref(false)

function availabilityBadge(row: StockRowView): {
  tone: 'danger' | 'warning' | 'success' | 'info' | 'neutral'
  label: string
} {
  if (row.isService) return { tone: 'neutral', label: 'Prestation' }
  if (!row.trackedInStock && row.position === null) {
    return row.item?.stock_mode === 'MADE_TO_ORDER'
      ? { tone: 'info', label: 'Sur mesure' }
      : { tone: 'neutral', label: 'Non suivi en stock' }
  }
  const available = stockUnits(row.centralAvailable)
  if (available <= 0n) return { tone: 'danger', label: 'Rupture' }
  const threshold = row.item?.low_stock_threshold ?? null
  if (threshold !== null && available <= stockUnits(threshold)) {
    return { tone: 'warning', label: 'Stock bas' }
  }
  return { tone: 'success', label: 'Disponible' }
}

const filteredRows = computed(() => {
  const query = availabilityQuery.value.trim()
  return allRows.value.filter((row) => {
    if (row.inactive && !showInactive.value) return false
    if (row.isService && query === '') return false
    if (stockScope.value === 'TRACKED' && !row.trackedInStock && !row.inactive) return false
    if (lowOrZeroOnly.value) {
      if (!row.trackedInStock && row.position === null) return false
      const badge = availabilityBadge(row)
      if (badge.tone !== 'danger' && badge.tone !== 'warning') return false
    }
    if (query === '') return true
    return matchesProductSearch(`${row.itemName} ${row.itemReference} ${row.locationName}`, query)
  })
})

const hasAvailabilityFilter = computed(
  () => availabilityQuery.value.trim() !== '' || lowOrZeroOnly.value || stockScope.value !== 'ALL',
)

function resetAvailabilityFilter(): void {
  availabilityQuery.value = ''
  stockScope.value = 'ALL'
  lowOrZeroOnly.value = false
}

// --- Panneau d'action rapide (Approvisionner / Mettre à jour le stock) -----------------------------

const quickAction = ref<{ mode: 'supply' | 'update'; itemId: string | null } | null>(null)
const actionAnchor = ref<HTMLElement | null>(null)
const notice = ref<string | null>(null)

async function openQuickAction(mode: 'supply' | 'update', itemId: string | null): Promise<void> {
  notice.value = null
  quickAction.value = { mode, itemId }
  await nextTick()
  actionAnchor.value?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
}

async function onQuickActionDone(message: string): Promise<void> {
  quickAction.value = null
  notice.value = message
  await Promise.all([availabilityRead.reload(), catalogRead.reload()])
}

// --- Stock initial groupé / import CSV (replié dès qu'il y a déjà du stock) ------------------------

const mutation = useMutation()
const reason = ref('')
const lines = ref<OpeningLineForm[]>([])
const openingItemQuery = ref('')
const lineErrors = ref<Record<string, Partial<Record<OpeningLineField, string>>>>({})
const general = ref<string | null>(null)
const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)
const askingPassword = ref(false)
let countedAt: string | null = null
const fieldRefs = new Map<string, { commit: () => boolean }>()

const saving = computed(() => mutation.state.value === 'saving')
const failure = computed(() =>
  mutation.state.value === 'reauthentication-required'
    ? null
    : salesFailureView(mutation.state.value),
)
const dirty = computed(() => lines.value.length > 0 || reason.value.trim() !== '')
useUnsavedChangesGuard(dirty)

const itemOptions = computed(() => {
  const needle = openingItemQuery.value.trim().toLowerCase()
  const selectedIds = new Set(
    lines.value.map((line) => line.itemId).filter((value): value is string => value !== null),
  )
  return stockedItems.value
    .filter((item) => {
      if (needle === '' || selectedIds.has(item.id)) return true
      return `${item.name} ${item.reference}`.toLowerCase().includes(needle)
    })
    .map((item) => ({ value: item.id, label: `${item.name} (${item.reference})` }))
})

function setRef(key: string, element: unknown): void {
  if (element === null) fieldRefs.delete(key)
  else fieldRefs.set(key, element as { commit: () => boolean })
}

const csvProblems = ref<ImportProblem[]>([])
const csvReading = ref(false)

function downloadOpeningTemplate(): void {
  const blob = new Blob([`\u{FEFF}${openingTemplateCsv()}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'modele-stock-initial.csv'
  link.click()
  URL.revokeObjectURL(url)
}

async function fillFromCsv(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  csvProblems.value = []
  if (file === null) return
  csvReading.value = true
  try {
    const parsed = readOpeningCsv(
      await file.text(),
      (await loadAllCatalogItems(Number.POSITIVE_INFINITY)).data,
      activeLocations.value,
    )
    csvProblems.value = parsed.problems
    if (parsed.problems.length === 0) {
      lines.value = parsed.lines
      notice.value = `${parsed.lines.length} ligne(s) reprise(s) du fichier : vérifiez-les, indiquez le motif puis enregistrez.`
    }
  } catch {
    csvProblems.value = [
      {
        line: 1,
        column: null,
        message: 'Le fichier ou le catalogue n’a pas pu être lu : réessayez.',
      },
    ]
  } finally {
    csvReading.value = false
    input.value = ''
  }
}

function addLine(): void {
  const onlyLocation = locations.value.length === 1 ? (locations.value[0]?.value ?? null) : null
  lines.value = [
    ...lines.value,
    {
      movementId: newUlid(),
      lotId: newUlid(),
      itemId: null,
      locationId: onlyLocation,
      quantity: null,
      batchNumber: '',
      expiresOn: null,
      unitCost: null,
    },
  ]
}

function updateLine(index: number, patch: Partial<OpeningLineForm>): void {
  const next = [...lines.value]
  const line = next[index]
  if (line === undefined) return
  next[index] = { ...line, ...patch }
  lines.value = next
  if (lineErrors.value[line.movementId] !== undefined) {
    const rest = { ...lineErrors.value }
    delete rest[line.movementId]
    lineErrors.value = rest
  }
}

function removeLine(index: number): void {
  lines.value = lines.value.filter((_line, position) => position !== index)
}

function fieldId(line: OpeningLineForm, field: OpeningLineField): string {
  return `stock-${line.movementId}-${field}`
}

const summary = computed<FieldErrorItem[]>(() => {
  const list: FieldErrorItem[] = []
  if (general.value !== null) list.push({ fieldId: 'stock-motif', message: general.value })
  lines.value.forEach((line, index) => {
    for (const [field, message] of Object.entries(lineErrors.value[line.movementId] ?? {})) {
      if (message === undefined) continue
      list.push({
        fieldId: fieldId(line, field as OpeningLineField),
        message: `Ligne ${index + 1} : ${message}`,
      })
    }
  })
  return list
})

function showErrors(
  errors: readonly { index: number; field: OpeningLineField; message: string }[],
): void {
  const byLine: Record<string, Partial<Record<OpeningLineField, string>>> = {}
  for (const error of errors) {
    const line = lines.value[error.index]
    if (line === undefined) continue
    byLine[line.movementId] = { ...(byLine[line.movementId] ?? {}), [error.field]: error.message }
  }
  lineErrors.value = byLine
}

async function afterOutcome(result: MutationOutcome): Promise<void> {
  switch (result.kind) {
    case 'synced': {
      const response = result.result as OpeningStockResponse
      const count = response.data.movements.length
      notice.value = `Stock initial enregistré sur le serveur : ${count} mouvement${count > 1 ? 's' : ''}.`
      lines.value = []
      reason.value = ''
      countedAt = null
      mutation.reset()
      await availabilityRead.reload()
      return
    }
    case 'reauthentication-required':
      askingPassword.value = true
      return
    case 'refused':
    case 'conflict': {
      const errors: { index: number; field: OpeningLineField; message: string }[] = []
      const others: string[] = []
      for (const [key, messages] of Object.entries(result.error.fields)) {
        const message = messages[0]
        if (message === undefined) continue
        const target = openingFieldFromServer(key)
        if (target === null) others.push(message)
        else errors.push({ ...target, message })
      }
      showErrors(errors)
      general.value =
        others.length > 0 ? others.join(' ') : errors.length === 0 ? result.error.message : null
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

async function submit(): Promise<void> {
  if (saving.value) return
  notice.value = null
  general.value = null
  lineErrors.value = {}
  const committed = [...fieldRefs.values()].map((field) => field.commit()).every(Boolean)
  const checked = validateOpeningStock({
    reason: reason.value,
    lines: lines.value,
    items: items.value,
  })
  if (
    !committed ||
    checked.errors.length > 0 ||
    checked.general !== null ||
    checked.reason === null
  ) {
    showErrors(checked.errors)
    general.value =
      checked.general ??
      (committed ? null : 'Certaines valeurs saisies sont refusées : corrigez-les.')
    await summaryBox.value?.focus()
    return
  }
  countedAt ??= currentInstant()
  await afterOutcome(
    await mutation.submit({
      name: 'RegisterOpeningStock',
      route: { method: 'POST', path: '/stock/opening', expectedVersion: 'omitted' },
      payload: buildOpeningStockPayload({ countedAt, reason: checked.reason, lines: lines.value }),
    }),
  )
}

async function retry(): Promise<void> {
  if (saving.value) return
  await afterOutcome(await mutation.retry())
}

async function onPasswordConfirmed(): Promise<void> {
  askingPassword.value = false
  await retry()
}
</script>

<template>
  <section aria-labelledby="titre-stock" class="max-w-4xl space-y-6">
    <PageHeader
      title-id="titre-stock"
      eyebrow="Stock et achats"
      title="Stock"
      subtitle="Approvisionnez vos produits, ajustez une quantité ou lancez un inventaire en quelques clics."
      icon="stock"
    />

    <!-- Actions principales bien visibles -->
    <div class="grid gap-3 sm:grid-cols-3">
      <button
        v-if="canQuickSupply && activeLocations.length > 0"
        type="button"
        class="flex min-h-14 items-center gap-3 rounded-xl border-2 border-primary bg-primary px-4 py-3 text-left text-primary-contrast shadow-card transition hover:bg-primary-strong"
        @click="openQuickAction('supply', null)"
      >
        <AppIcon name="plus" :size="20" class="shrink-0" />
        <span>
          <span class="block text-base font-semibold">Approvisionner le stock</span>
          <span class="block text-xs opacity-90">Ajouter de la marchandise reçue</span>
        </span>
      </button>

      <RouterLink
        v-if="canInventory"
        :to="
          openInventory
            ? { name: 'inventory', params: { id: openInventory.id } }
            : { name: 'inventories' }
        "
        class="flex min-h-14 items-center gap-3 rounded-xl border-2 border-gold bg-surface px-4 py-3 text-left text-ink shadow-card transition hover:bg-canvas"
      >
        <AppIcon name="clipboard" :size="20" class="shrink-0 text-gold-ink" />
        <span>
          <span class="block text-base font-semibold">{{
            openInventory ? 'Reprendre l’inventaire' : 'Faire l’inventaire'
          }}</span>
          <span class="block text-xs text-muted">{{
            openInventory
              ? `${openInventory.reference} (${openInventory.counted_lines}/${openInventory.line_count} comptés)`
              : 'Compter les produits un à un'
          }}</span>
        </span>
      </RouterLink>

      <button
        v-if="canOpen && activeLocations.length > 0"
        type="button"
        class="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left text-ink shadow-card transition hover:border-primary hover:bg-canvas"
        @click="openQuickAction('update', null)"
      >
        <AppIcon name="edit" :size="20" class="shrink-0 text-primary" />
        <span>
          <span class="block text-base font-semibold">Mettre à jour un stock</span>
          <span class="block text-xs text-muted">Corriger une quantité ou une casse</span>
        </span>
      </button>
    </div>

    <!-- Accès secondaires regroupés -->
    <div class="flex flex-wrap gap-2">
      <LinkButton v-if="canCatalog" :to="{ name: 'catalogue' }" variant="secondary"
        >Catalogue produits</LinkButton
      >
      <LinkButton v-if="canReceive" :to="{ name: 'goods-receipts' }" variant="ghost"
        >Réceptions fournisseur</LinkButton
      >
      <LinkButton v-if="canReceive" :to="{ name: 'suppliers' }" variant="ghost"
        >Fournisseurs</LinkButton
      >
      <LinkButton :to="{ name: 'stock-alerts' }" variant="ghost">Alertes et seuils</LinkButton>
      <LinkButton v-if="canOpen" :to="{ name: 'stock-movement' }" variant="ghost"
        >Casse ou ajustement</LinkButton
      >
    </div>

    <StateMessage v-if="notice" state="success" :title="notice" />

    <SalesReadMessage
      v-if="
        locationRead.state.value !== 'ready' &&
        locationRead.state.value !== 'empty' &&
        locationRead.state.value !== 'loading'
      "
      :state="locationRead.state.value"
      subject="les emplacements de stock"
      :error="locationRead.error.value"
      @retry="locationRead.reload()"
    />
    <StateMessage
      v-else-if="locations.length === 0 && locationRead.state.value !== 'loading'"
      state="empty"
      title="Aucun emplacement de stock"
    >
      Le cabinet n’a aucun emplacement de stock actif : demandez à l’administrateur système de
      finaliser l’initialisation des emplacements avant toute saisie de stock.
    </StateMessage>

    <!-- Panneau d'action rapide (Approvisionner / Mettre à jour le stock) -->
    <div ref="actionAnchor">
      <StockActionPanel
        v-if="quickAction !== null && activeLocations.length > 0"
        :mode="quickAction.mode"
        :initial-item-id="quickAction.itemId"
        :items="manageableItems"
        :positions="positions"
        :locations="activeLocations"
        :suppliers="activeSuppliers"
        :can-receive="canReceive"
        :can-adjust="canOpen"
        :can-manage-catalog="canCatalog"
        :with-cost="withCost"
        @done="onQuickActionDone"
        @cancel="quickAction = null"
      />
    </div>

    <!-- Liste des produits -->
    <section aria-labelledby="titre-disponibilites" class="space-y-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="titre-disponibilites" class="text-lg font-semibold">Produits et stocks</h2>
        <p v-if="manageableItems.length > 0" class="text-sm text-muted">
          {{ manageableItems.length }} produit{{ manageableItems.length > 1 ? 's' : '' }} actif{{
            manageableItems.length > 1 ? 's' : ''
          }}
          <template v-if="stockedItems.length < manageableItems.length">
            · {{ stockedItems.length }} suivi{{ stockedItems.length > 1 ? 's' : '' }} en stock
          </template>
        </p>
      </div>

      <SalesReadMessage
        v-if="availabilityRead.state.value !== 'ready' && availabilityRead.state.value !== 'empty'"
        :state="availabilityRead.state.value"
        subject="le stock"
        :error="availabilityRead.error.value"
        @retry="availabilityRead.reload()"
      />
      <StateMessage
        v-else-if="allRows.length === 0 && catalogRead.state.value !== 'loading'"
        state="empty"
        title="Aucun produit en stock"
      >
        Aucun article géré en stock n’est encore configuré dans le catalogue.
      </StateMessage>
      <template v-else>
        <div class="card space-y-3 p-4">
          <div class="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <TextField
              v-model="availabilityQuery"
              label="Rechercher un produit"
              type="search"
              control-id="stock-filtre-disponibilites"
              placeholder="Nom ou référence…"
            />
            <CheckboxField
              v-model="lowOrZeroOnly"
              label="Stock bas ou rupture uniquement"
              control-id="stock-filtre-bas"
            />
          </div>
          <div
            v-if="stockedItems.length < manageableItems.length"
            class="flex flex-wrap gap-2"
            role="group"
            aria-label="Filtrer par suivi de stock"
          >
            <button
              type="button"
              :aria-pressed="stockScope === 'ALL'"
              :class="[
                'inline-flex min-h-10 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                stockScope === 'ALL'
                  ? 'border-primary bg-primary text-primary-contrast'
                  : 'border-line bg-canvas text-ink hover:bg-surface',
              ]"
              @click="stockScope = 'ALL'"
            >
              Tous les produits ({{ manageableItems.length }})
            </button>
            <button
              type="button"
              :aria-pressed="stockScope === 'TRACKED'"
              :class="[
                'inline-flex min-h-10 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                stockScope === 'TRACKED'
                  ? 'border-primary bg-primary text-primary-contrast'
                  : 'border-line bg-canvas text-ink hover:bg-surface',
              ]"
              @click="stockScope = 'TRACKED'"
            >
              Suivis en stock ({{ stockedItems.length }})
            </button>
          </div>
          <CheckboxField
            v-if="inactiveCount > 0"
            v-model="showInactive"
            :label="`Afficher aussi les anciens articles désactivés (${inactiveCount})`"
            control-id="stock-filtre-desactives"
          />
        </div>

        <StateMessage
          v-if="filteredRows.length === 0 && hasAvailabilityFilter"
          state="empty"
          title="Aucun produit correspondant"
        >
          Aucun produit ne correspond à ce filtre.
          <template #action>
            <AppButton variant="secondary" @click="resetAvailabilityFilter"
              >Afficher tous les produits</AppButton
            >
          </template>
        </StateMessage>

        <ul v-else class="space-y-3">
          <li
            v-for="row in filteredRows"
            :key="row.key"
            class="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card transition hover:border-primary/50"
          >
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <p class="text-base font-semibold break-words text-ink">{{ row.itemName }}</p>
                  <StatusChip :tone="availabilityBadge(row).tone">
                    {{ availabilityBadge(row).label }}
                  </StatusChip>
                  <StatusChip v-if="row.inactive" tone="neutral">Désactivé</StatusChip>
                </div>
                <p class="text-sm text-muted break-words">
                  <template v-if="row.itemReference">{{ row.itemReference }} · </template>
                  {{ row.locationName }}
                </p>
              </div>
              <div v-if="!row.isService" class="text-right">
                <p class="text-xs font-medium tracking-wide text-muted uppercase">Disponible</p>
                <p class="text-2xl font-bold tabular-nums text-ink">
                  {{
                    !row.trackedInStock && row.position === null
                      ? '—'
                      : quantityLabel(row.centralAvailable)
                  }}
                </p>
              </div>
            </div>

            <div
              v-if="!row.isService && (row.trackedInStock || row.position !== null)"
              class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted"
            >
              <span>
                En stock (physique) :
                <strong class="tabular-nums text-ink">{{ quantityLabel(row.onHand) }}</strong>
              </span>
              <span v-if="stockUnits(row.reserved) > 0n">
                Réservé (factures) :
                <strong class="tabular-nums text-ink">{{ quantityLabel(row.reserved) }}</strong>
              </span>
              <span v-if="stockUnits(row.offlineAllocated) > 0n">
                Quotas postes :
                <strong class="tabular-nums text-ink">{{
                  quantityLabel(row.offlineAllocated)
                }}</strong>
              </span>
            </div>
            <p v-else-if="!row.isService" class="text-sm text-muted">
              Pas encore suivi en stock — utilisez « + Approvisionner » ou « Mettre à jour le stock
              » pour commencer à suivre sa quantité.
            </p>

            <ul v-if="row.lots.length > 0" class="space-y-0.5 text-sm text-muted">
              <li v-for="lot in row.lots" :key="lot.lot_id" class="break-words">
                Lot {{ lot.batch_number }}
                <template v-if="lot.expires_on">
                  · expire le {{ lot.expires_on.split('-').reverse().join('/') }}</template
                >
                · {{ quantityLabel(lot.on_hand) }} en stock
                <template v-if="lot.status === 'QUARANTINE'">
                  · en quarantaine (jamais réservé)</template
                >
              </li>
            </ul>

            <div class="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <AppButton
                v-if="
                  !row.inactive &&
                  !row.isService &&
                  canQuickSupply &&
                  activeLocations.length > 0 &&
                  (row.trackedInStock || canCatalog)
                "
                variant="primary"
                :accessible-name="`Approvisionner ${row.itemName}`"
                @click="openQuickAction('supply', row.itemId)"
                >+ Approvisionner</AppButton
              >
              <AppButton
                v-if="
                  !row.inactive &&
                  !row.isService &&
                  canOpen &&
                  activeLocations.length > 0 &&
                  (row.trackedInStock || canCatalog)
                "
                variant="secondary"
                :accessible-name="`Mettre à jour le stock de ${row.itemName}`"
                @click="openQuickAction('update', row.itemId)"
                >Mettre à jour le stock</AppButton
              >
              <LinkButton
                v-if="canCatalog && row.item !== null"
                :to="{ name: 'catalogue', query: { article: row.itemId } }"
                variant="ghost"
                >Fiche produit</LinkButton
              >
              <RouterLink
                v-if="!row.isService"
                :to="{ name: 'stock-history', query: { article: row.itemId } }"
                class="text-link inline-flex min-h-11 items-center px-2 text-sm"
                >Historique</RouterLink
              >
            </div>
          </li>
        </ul>

        <FreshnessNote
          v-if="availabilityRead.freshness.value"
          :freshness="availabilityRead.freshness.value"
          :time-zone="timeZone"
        />
      </template>
    </section>

    <!-- Import groupé / stock initial CSV (replié au quotidien) -->
    <details
      v-if="canOpen && activeLocations.length > 0"
      :open="positions.length === 0 && lines.length > 0"
      class="rounded-xl border border-line bg-surface p-4 shadow-card"
    >
      <summary class="cursor-pointer text-base font-semibold text-ink">
        Stock initial groupé / import CSV (mise en route)
      </summary>

      <section aria-labelledby="titre-stock-initial" class="mt-4 space-y-4">
        <h2 id="titre-stock-initial" class="sr-only">Stock initial</h2>
        <p class="text-sm text-muted">
          Utile pour saisir en une seule fois le stock de départ de nouveaux produits ou importer un
          fichier CSV. Pour un produit déjà en stock, utilisez plutôt « + Approvisionner » ou «
          Mettre à jour le stock ».
        </p>

        <form
          novalidate
          aria-labelledby="titre-stock-initial"
          class="space-y-4"
          @submit.prevent="submit"
        >
          <ErrorSummary ref="summaryBox" :errors="summary" />
          <StateMessage v-if="failure" :state="failure.state" :title="failure.title">
            {{ mutation.failureMessage.value }}
            <template v-if="failure.retry" #action>
              <AppButton variant="secondary" :pending="saving" @click="retry"
                >Réessayer l’enregistrement</AppButton
              >
            </template>
          </StateMessage>
          <StateMessage
            v-if="mutation.state.value === 'reauthentication-required' && !askingPassword"
            state="error"
            title="Confirmation du mot de passe demandée"
          >
            Rien n’a été enregistré : confirmez votre mot de passe pour reprendre.
            <template #action>
              <AppButton variant="secondary" @click="askingPassword = true"
                >Confirmer mon mot de passe</AppButton
              >
            </template>
          </StateMessage>

          <div v-if="lines.length > 0 && stockedItems.length > 1" class="card p-4">
            <TextField
              v-model="openingItemQuery"
              label="Filtrer les articles du catalogue"
              hint="Réduit les choix dans les listes « Article géré en stock » ci-dessous."
              type="search"
              control-id="stock-initial-filtre-articles"
            />
          </div>

          <ul v-if="lines.length > 0" class="space-y-3">
            <li
              v-for="(line, index) in lines"
              :key="line.movementId"
              class="space-y-3 rounded-xl border border-line bg-canvas p-3"
            >
              <div class="flex flex-wrap items-start justify-between gap-2">
                <h3 class="text-base font-semibold">Ligne {{ index + 1 }}</h3>
                <AppButton
                  variant="ghost"
                  :disabled="saving"
                  :accessible-name="`Retirer la ligne ${index + 1}`"
                  @click="removeLine(index)"
                  >Retirer la ligne</AppButton
                >
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <SelectField
                  :model-value="line.itemId"
                  label="Article géré en stock"
                  :options="itemOptions"
                  :control-id="fieldId(line, 'itemId')"
                  :error="lineErrors[line.movementId]?.itemId ?? null"
                  required
                  @update:model-value="updateLine(index, { itemId: $event })"
                />
                <SelectField
                  :model-value="line.locationId"
                  label="Emplacement"
                  :options="locations"
                  :control-id="fieldId(line, 'locationId')"
                  :error="lineErrors[line.movementId]?.locationId ?? null"
                  required
                  @update:model-value="updateLine(index, { locationId: $event })"
                />
                <DecimalField
                  :ref="(element) => setRef(`${line.movementId}-q`, element)"
                  :model-value="line.quantity"
                  kind="quantity"
                  field="quantity"
                  label="Quantité comptée"
                  :control-id="fieldId(line, 'quantity')"
                  :error="lineErrors[line.movementId]?.quantity ?? null"
                  required
                  @update:model-value="updateLine(index, { quantity: $event })"
                />
                <MoneyField
                  v-if="withCost"
                  :ref="(element) => setRef(`${line.movementId}-c`, element)"
                  :model-value="line.unitCost"
                  label="Coût d’achat unitaire (facultatif)"
                  field="unit_cost"
                  hint="Inconnu : laisser vide (jamais 0)."
                  @update:model-value="updateLine(index, { unitCost: $event })"
                />
                <TextField
                  :model-value="line.batchNumber"
                  label="Numéro de lot"
                  :hint="
                    line.itemId && items.get(line.itemId)?.requires_expiry
                      ? 'Obligatoire pour un article périssable.'
                      : 'Facultatif.'
                  "
                  :maxlength="64"
                  :control-id="fieldId(line, 'batchNumber')"
                  :error="lineErrors[line.movementId]?.batchNumber ?? null"
                  @update:model-value="updateLine(index, { batchNumber: $event })"
                />
                <DateField
                  :ref="(element) => setRef(`${line.movementId}-d`, element)"
                  :model-value="line.expiresOn"
                  label="Date d’expiration"
                  :control-id="fieldId(line, 'expiresOn')"
                  :error="lineErrors[line.movementId]?.expiresOn ?? null"
                  @update:model-value="updateLine(index, { expiresOn: $event })"
                />
              </div>
            </li>
          </ul>
          <AppButton variant="secondary" :disabled="saving" @click="addLine"
            >Ajouter une ligne</AppButton
          >

          <div class="space-y-2 rounded-lg border border-line bg-canvas p-3">
            <label for="stock-fichier-csv" class="field-label block"
              >Remplir depuis un fichier CSV (facultatif)</label
            >
            <p class="text-sm text-muted">
              Colonnes : reference, quantite, emplacement, lot, peremption, cout_unitaire.
            </p>
            <input
              id="stock-fichier-csv"
              type="file"
              accept=".csv,text/csv"
              class="block min-h-11 w-full max-w-full text-base"
              :disabled="saving || csvReading"
              @change="fillFromCsv"
            />
            <AppButton variant="ghost" @click="downloadOpeningTemplate"
              >Télécharger le modèle de stock initial</AppButton
            >
            <StateMessage
              v-if="csvProblems.length > 0"
              state="error"
              title="Le fichier est à corriger : le formulaire n’a pas été modifié"
            >
              <ul class="mt-2 list-disc space-y-1 pl-5">
                <li v-for="(item, index) in csvProblems" :key="index">
                  Ligne {{ item.line
                  }}<template v-if="item.column"> ({{ item.column }})</template> :
                  {{ item.message }}
                </li>
              </ul>
            </StateMessage>
          </div>

          <TextAreaField
            v-model="reason"
            label="Motif du comptage"
            hint="Par exemple : comptage d’ouverture du cabinet."
            :maxlength="REASON_MAX_LENGTH"
            control-id="stock-motif"
            required
          />
          <AppButton type="submit" :pending="saving" pending-label="Enregistrement en cours…"
            >Enregistrer le stock initial</AppButton
          >
        </form>
      </section>
    </details>

    <PasswordConfirmDialog
      :open="askingPassword"
      action="L’enregistrement du stock initial"
      @confirmed="onPasswordConfirmed"
      @cancel="askingPassword = false"
    />
  </section>
</template>
