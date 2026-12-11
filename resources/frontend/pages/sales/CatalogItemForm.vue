<script setup lang="ts">
/**
 * Création ou modification d'un article du catalogue (B01), par la gérante (`catalog.manage`), EN
 * LIGNE. Référence unique, catégorie et unité du référentiel, prix de vente en FCFA, mode de stock
 * (sans stock, stocké, sur mesure), règle fiscale éventuelle, et — pour un article géré en stock
 * avec droit `stock.adjust` — saisie ou mise à jour directe de la quantité en stock (enregistrée via
 * le journal de stock : `RegisterOpeningStock` s'il n'existe pas encore de position, ou
 * `RegisterStockMovement` `ADJUSTMENT` pour l'écart signé exact sinon).
 */
import { computed, ref, shallowRef, watch } from 'vue'

import type { MutationOutcome } from '@/app/services/mutations'
import { useMutation } from '@/app/services/useMutation'
import { canOnScreen, moduleOpenOnScreen, revalidateSession } from '@/app/session'
import { useUnsavedChangesGuard } from '@/app/unsavedChanges'
import ErrorSummary, { type FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import CheckboxField from '@/components/form/CheckboxField.vue'
import DateField from '@/components/form/DateField.vue'
import DecimalField from '@/components/form/DecimalField.vue'
import MoneyField from '@/components/form/MoneyField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextField from '@/components/form/TextField.vue'
import PasswordConfirmDialog from '@/components/session/PasswordConfirmDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import {
  blankCatalogForm,
  CATALOG_TEXT_LIMITS,
  CATEGORY_LABELS,
  type CatalogErrors,
  type CatalogField,
  catalogFieldFromServer,
  catalogFormFromItem,
  type CatalogItemForm,
  STOCK_MODE_LABELS,
  UNIT_INTEGER_ONLY,
  validateCatalogForm,
} from '@/domain/billing/catalog'
import type {
  CatalogItem,
  CatalogItemResponse,
  CatalogItemsStockMode,
  StockAvailability,
  StockLocation,
  TaxRule,
} from '@/domain/contracts/generated'
import { buildMovementPayload, quantityLabel } from '@/domain/inventory/delivery'
import { buildOpeningStockPayload } from '@/domain/inventory/opening'
import { BATCH_NUMBER_MAX } from '@/domain/inventory/purchasing'
import {
  editableQuantity,
  formatSignedDelta,
  parseTargetStockQuantity,
  planDirectStockUpdate,
  signedDeltaOf,
} from '@/domain/inventory/quickStock'
import { currentInstant } from '@/domain/patients/visits'
import { formatMoney } from '@/domain/values/money'
import { newUlid } from '@/domain/values/ulid'
import { useStockCommand } from '@/pages/stock/useStockCommand'

import { salesFailureView } from './failureView'
import { unitLabel } from './format'

const props = withDefaults(
  defineProps<{
    /** Article modifié, ou null pour une création. */
    item?: CatalogItem | null
    taxRules: readonly TaxRule[]
    /** Version actuelle relue après un conflit (fournie par la liste), ou null. */
    latest?: CatalogItem | null
    /** Positions de stock actuelles de l'article (édition). */
    stockPositions?: readonly StockAvailability[]
    /** Emplacements de stock actifs du cabinet. */
    stockLocations?: readonly StockLocation[]
  }>(),
  {
    item: null,
    latest: null,
    stockPositions: () => [],
    stockLocations: () => [],
  },
)

const emit = defineEmits<{
  saved: [item: CatalogItem, stockUpdated: boolean]
  cancel: []
  reload: []
}>()

const mutation = useMutation()
const stockCommand = useStockCommand('La mise à jour du stock exige l’autorisation de la gérante.')

const baseline = shallowRef<CatalogItem | null>(props.item)
const form = ref<CatalogItemForm>(
  props.item === null ? blankCatalogForm() : catalogFormFromItem(props.item),
)
const initial = JSON.stringify(form.value)
const errors = ref<CatalogErrors>({})
const general = ref<string | null>(null)
const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)
const priceField = ref<{ commit: () => boolean } | null>(null)
const costField = ref<{ commit: () => boolean } | null>(null)
const thresholdField = ref<{ commit: () => boolean } | null>(null)
const saved = ref(false)
const needsReload = ref(false)

// --- Quantité en stock directement modifiable depuis la fiche catalogue ---
const canEditStock = computed(
  () =>
    canOnScreen('stock.adjust') && moduleOpenOnScreen('stock') && props.stockLocations.length > 0,
)
const stockLocationId = ref<string | null>(
  props.stockPositions[0]?.location_id ?? props.stockLocations[0]?.id ?? null,
)
const currentPosition = computed<StockAvailability | null>(() => {
  if (props.item === null || stockLocationId.value === null) return null
  return (
    props.stockPositions.find((row) => row.location_id === stockLocationId.value) ??
    props.stockPositions[0] ??
    null
  )
})
const existingLots = computed(() => currentPosition.value?.lots ?? [])
const selectedLotId = ref<string | null>(
  existingLots.value.length === 1 ? (existingLots.value[0]?.lot_id ?? null) : null,
)
const selectedLot = computed(
  () => existingLots.value.find((lot) => lot.lot_id === selectedLotId.value) ?? null,
)
const currentOnHand = computed(() => {
  if (selectedLot.value !== null) return selectedLot.value.on_hand
  return currentPosition.value?.on_hand ?? '0.000'
})
const currentReserved = computed(() => {
  if (selectedLot.value !== null) return selectedLot.value.reserved
  return currentPosition.value?.reserved ?? '0.000'
})
const currentAvailable = computed(() => currentPosition.value?.central_available ?? '0.000')

const stockQuantity = ref(props.item === null ? '' : editableQuantity(currentOnHand.value))
const initialStockQuantity = ref(stockQuantity.value)
const stockBatchNumber = ref('')
const stockExpiresOn = ref<string | null>(null)
const stockErrors = ref<{
  quantity?: string | undefined
  lot?: string | undefined
  batchNumber?: string | undefined
  expiresOn?: string | undefined
}>({})
const savedCatalogItem = shallowRef<CatalogItem | null>(null)

watch(
  () => props.stockLocations,
  (list) => {
    if (stockLocationId.value === null && list.length > 0) {
      stockLocationId.value = list[0]?.id ?? null
    }
  },
  { immediate: true },
)

watch(
  () => [currentPosition.value, selectedLotId.value] as const,
  () => {
    if (props.item === null) return
    const lots = currentPosition.value?.lots ?? []
    if (selectedLotId.value === null && lots.length === 1) {
      selectedLotId.value = lots[0]?.lot_id ?? null
    }
    const next = editableQuantity(currentOnHand.value)
    if (stockQuantity.value === initialStockQuantity.value) {
      stockQuantity.value = next
    }
    initialStockQuantity.value = next
  },
)

const locationOptions = computed(() =>
  props.stockLocations.map((loc) => ({ value: loc.id, label: `${loc.name} (${loc.code})` })),
)
const lotOptions = computed(() =>
  existingLots.value.map((lot) => ({
    value: lot.lot_id,
    label: `Lot ${lot.batch_number}${lot.expires_on ? ` (exp. ${lot.expires_on.split('-').reverse().join('/')})` : ''} — ${quantityLabel(lot.on_hand)} en stock`,
  })),
)

const canHaveStock = computed(() => canEditStock.value && form.value.categoryCode !== 'SERVICE')

const stockChanged = computed(() => {
  if (!canHaveStock.value) return false
  const trimmed = stockQuantity.value.trim()
  if (props.item === null || form.value.stockMode !== 'STOCKED') {
    return trimmed !== '' && trimmed !== '0'
  }
  return trimmed !== initialStockQuantity.value.trim()
})

const liveStockPreview = computed(() => {
  if (!canHaveStock.value) return null
  const trimmed = stockQuantity.value.trim()
  if (trimmed === '') return null
  const parsed = parseTargetStockQuantity(trimmed, form.value.quantityIntegerOnly)
  if (!parsed.ok) return null
  if (form.value.stockMode !== 'STOCKED') {
    return parsed.value.isZero()
      ? null
      : `Enregistrer activera le suivi de stock et définira la quantité à ${quantityLabel(parsed.value.canonical())}.`
  }
  if (props.item === null || currentPosition.value === null) {
    return parsed.value.isZero()
      ? null
      : `Stock initial enregistré : ${quantityLabel(parsed.value.canonical())}.`
  }
  const delta = signedDeltaOf(currentOnHand.value, parsed.value)
  if (delta.isZero()) return null
  return `Écart appliqué au stock : ${formatSignedDelta(delta)} (de ${quantityLabel(currentOnHand.value)} à ${quantityLabel(parsed.value.canonical())}).`
})

const needsInitialLotFields = computed(() => {
  if (!canHaveStock.value || !form.value.requiresExpiry) {
    return false
  }
  if (currentPosition.value !== null) return false
  const parsed = parseTargetStockQuantity(stockQuantity.value, form.value.quantityIntegerOnly)
  return parsed.ok && !parsed.value.isZero()
})

const withCost = computed(() => canOnScreen('catalog.purchase_cost.read'))
const catalogChanged = computed(() => JSON.stringify(form.value) !== initial)
const saving = computed(
  () => mutation.state.value === 'saving' || stockCommand.mutation.state.value === 'saving',
)
const failure = computed(() =>
  mutation.state.value === 'conflict' ? null : salesFailureView(mutation.state.value),
)
const dirty = computed(() => !saved.value && (catalogChanged.value || stockChanged.value))
useUnsavedChangesGuard(dirty)

const prefix = computed(() =>
  props.item === null ? 'article-nouveau' : `article-${props.item.id}`,
)
function fieldId(field: CatalogField | 'stockQuantity'): string {
  return `${prefix.value}-${field}`
}

const categoryOptions = Object.entries(CATEGORY_LABELS).map(([value, label]) => ({ value, label }))
const unitOptions = Object.keys(UNIT_INTEGER_ONLY).map((value) => ({
  value,
  label: unitLabel(value),
}))
const stockOptions = (Object.keys(STOCK_MODE_LABELS) as CatalogItemsStockMode[]).map((value) => ({
  value,
  label: STOCK_MODE_LABELS[value],
}))
const taxOptions = computed(() =>
  props.taxRules.map((rule) => ({
    value: rule.id,
    label: `${rule.label} (${rule.code})${rule.validated_at === null ? ' — non validée' : ''}`,
  })),
)

const LABELS: Readonly<Record<CatalogField, string>> = {
  reference: 'Référence',
  categoryCode: 'Catégorie',
  name: 'Nom',
  brand: 'Marque',
  model: 'Modèle',
  unitCode: 'Unité',
  quantityIntegerOnly: 'Quantité entière',
  salePrice: 'Prix de vente',
  purchaseCost: 'Coût d’achat',
  taxRuleId: 'Règle fiscale',
  stockMode: 'Mode de stock',
  requiresExpiry: 'Lot et date d’expiration',
  lowStockThreshold: 'Seuil de stock bas',
  expiryAlertDays: 'Délai d’alerte de péremption',
  active: 'Article actif',
  publicVisibility: 'Visible sur le site public',
}

const summary = computed<FieldErrorItem[]>(() => {
  const items: FieldErrorItem[] = []
  for (const [field, message] of Object.entries(errors.value) as [CatalogField, string][]) {
    items.push({ fieldId: fieldId(field), message: `${LABELS[field]} : ${message}` })
  }
  if (stockErrors.value.quantity !== undefined) {
    items.push({
      fieldId: fieldId('stockQuantity'),
      message: `Quantité en stock : ${stockErrors.value.quantity}`,
    })
  }
  if (stockErrors.value.lot !== undefined) {
    items.push({
      fieldId: `${prefix.value}-stockLot`,
      message: `Lot : ${stockErrors.value.lot}`,
    })
  }
  if (stockErrors.value.batchNumber !== undefined) {
    items.push({
      fieldId: `${prefix.value}-stockBatch`,
      message: `Numéro de lot : ${stockErrors.value.batchNumber}`,
    })
  }
  if (stockErrors.value.expiresOn !== undefined) {
    items.push({
      fieldId: `${prefix.value}-stockExpiry`,
      message: `Date d’expiration : ${stockErrors.value.expiresOn}`,
    })
  }
  if (general.value !== null) items.push({ fieldId: fieldId('reference'), message: general.value })
  return items
})

function set<K extends keyof CatalogItemForm>(key: K, value: CatalogItemForm[K]): void {
  form.value = { ...form.value, [key]: value }
  if (errors.value[key] !== undefined) {
    const rest = { ...errors.value }
    delete rest[key]
    errors.value = rest
  }
}

function setUnit(value: string | null): void {
  set('unitCode', value)
  if (value !== null && UNIT_INTEGER_ONLY[value] === true) set('quantityIntegerOnly', true)
}

function stepStock(delta: number): void {
  const current = Number(stockQuantity.value.replace(',', '.'))
  const base = Number.isFinite(current) ? current : Number(currentOnHand.value)
  const next = Math.max(0, Math.round((base + delta) * 1000) / 1000)
  stockQuantity.value = String(next)
  if (stockErrors.value.quantity !== undefined) {
    stockErrors.value = { ...stockErrors.value, quantity: undefined }
  }
}

function finishStockOutcome(item: CatalogItem, outcome: MutationOutcome): void {
  if (outcome.kind === 'synced') {
    saved.value = true
    stockCommand.mutation.reset()
    emit('saved', item, true)
    return
  }
  if (outcome.kind === 'reauthentication-required') return
  const fields = stockCommand.fields.value
  const next: typeof stockErrors.value = {}
  if (fields['signed_quantity'] !== undefined) next.quantity = fields['signed_quantity']
  if (fields['lines.0.quantity'] !== undefined) next.quantity = fields['lines.0.quantity']
  if (fields['lot_id'] !== undefined) next.lot = fields['lot_id']
  if (fields['lines.0.lot.batch_number'] !== undefined) {
    next.batchNumber = fields['lines.0.lot.batch_number']
  }
  if (fields['lines.0.lot.expires_on'] !== undefined) {
    next.expiresOn = fields['lines.0.lot.expires_on']
  }
  stockErrors.value = next
  general.value =
    Object.keys(next).length === 0
      ? (stockCommand.message.value ?? 'Le stock n’a pas pu être mis à jour.')
      : null
  void summaryBox.value?.focus()
}

async function applyStockChange(item: CatalogItem): Promise<void> {
  const reason =
    props.item === null
      ? 'Stock initial depuis le catalogue'
      : 'Mise à jour du stock depuis le catalogue'
  const plan = planDirectStockUpdate({
    item,
    position: currentPosition.value,
    lotId: selectedLotId.value,
    targetText: stockQuantity.value,
    reason,
    batchNumber: stockBatchNumber.value,
    expiresOn: stockExpiresOn.value,
  })
  if (!plan.ok) {
    stockErrors.value = plan.errors
    await summaryBox.value?.focus()
    return
  }
  if (plan.action === 'noop') {
    saved.value = true
    emit('saved', item, false)
    return
  }
  if (plan.action === 'opening') {
    const locId = stockLocationId.value ?? props.stockLocations[0]?.id ?? null
    if (locId === null) {
      general.value = 'Aucun emplacement de stock actif.'
      await summaryBox.value?.focus()
      return
    }
    const outcome = await stockCommand.send({
      name: 'RegisterOpeningStock',
      route: { method: 'POST', path: '/stock/opening', expectedVersion: 'omitted' },
      payload: buildOpeningStockPayload({
        countedAt: currentInstant(),
        reason: plan.reason,
        lines: [
          {
            movementId: newUlid(),
            lotId: newUlid(),
            itemId: item.id,
            locationId: locId,
            quantity: plan.quantity,
            batchNumber: plan.lot?.batchNumber ?? '',
            expiresOn: plan.lot?.expiresOn ?? null,
            unitCost: item.purchase_cost ?? null,
          },
        ],
      }),
    })
    finishStockOutcome(item, outcome)
    return
  }

  const outcome = await stockCommand.send({
    name: 'RegisterStockMovement',
    payload: buildMovementPayload({
      movementId: stockCommand.mutation.effectId('movement_id'),
      itemId: item.id,
      positionId: plan.positionId,
      lotId: plan.lotId,
      kind: 'ADJUSTMENT',
      signedQuantity: plan.signedQuantity,
      approvalId: stockCommand.approvalId.value,
      reason: plan.reason,
      occurredAt: currentInstant(),
    }),
    expectedVersion: null,
  })
  finishStockOutcome(item, outcome)
}

async function afterCatalogOutcome(result: MutationOutcome): Promise<void> {
  switch (result.kind) {
    case 'synced': {
      const savedItem = (result.result as CatalogItemResponse).data
      savedCatalogItem.value = savedItem
      baseline.value = savedItem
      if (stockChanged.value) {
        await applyStockChange(savedItem)
        return
      }
      saved.value = true
      emit('saved', savedItem, false)
      return
    }
    case 'conflict':
      needsReload.value = true
      emit('reload')
      return
    case 'refused': {
      const byField: CatalogErrors = {}
      const others: string[] = []
      for (const [key, messages] of Object.entries(result.error.fields)) {
        const message = messages[0]
        if (message === undefined) continue
        const field = catalogFieldFromServer(key)
        if (field === null) others.push(message)
        else byField[field] = message
      }
      errors.value = byField
      general.value =
        others.length > 0
          ? others.join(' ')
          : Object.keys(byField).length === 0
            ? result.error.message
            : null
      await summaryBox.value?.focus()
      return
    }
    case 'session-expired':
    case 'reauthentication-required':
      void revalidateSession().catch(() => undefined)
      return
    default:
      return
  }
}

/** Version actuelle relue (conflit) : la saisie est conservée, la version attendue est mise à jour. */
function adoptLatest(): void {
  if (props.latest === null) return
  baseline.value = props.latest
  needsReload.value = false
}

async function submit(): Promise<void> {
  if (saving.value) return
  errors.value = {}
  stockErrors.value = {}
  general.value = null
  const committed = [
    priceField.value?.commit() ?? true,
    costField.value?.commit() ?? true,
    thresholdField.value?.commit() ?? true,
  ].every(Boolean)
  // Si une quantité en stock est saisie sur un produit non encore suivi, active automatiquement `STOCKED`.
  const effectiveForm: CatalogItemForm =
    stockChanged.value && form.value.stockMode !== 'STOCKED'
      ? { ...form.value, stockMode: 'STOCKED' }
      : form.value
  const checked = validateCatalogForm(effectiveForm)
  if (!committed || !checked.ok) {
    errors.value = checked.ok ? {} : checked.errors
    if (!committed && checked.ok)
      general.value = 'Certaines valeurs saisies sont refusées : corrigez-les.'
    await summaryBox.value?.focus()
    return
  }

  // Valide aussi la quantité en stock AVANT toute écriture catalogue pour éviter un enregistrement partiel.
  if (stockChanged.value) {
    const precheck = planDirectStockUpdate({
      item: {
        quantity_integer_only: effectiveForm.quantityIntegerOnly,
        requires_expiry: effectiveForm.requiresExpiry,
      },
      position: props.item === null ? null : currentPosition.value,
      lotId: selectedLotId.value,
      targetText: stockQuantity.value,
      reason: 'Mise à jour du stock depuis le catalogue',
      batchNumber: stockBatchNumber.value,
      expiresOn: stockExpiresOn.value,
    })
    if (!precheck.ok) {
      stockErrors.value = precheck.errors
      await summaryBox.value?.focus()
      return
    }
  }

  // Si seul le stock a été modifié sur un article existant déjà suivi en stock, on met à jour directement le stock.
  const needsCatalogSave =
    catalogChanged.value || (stockChanged.value && form.value.stockMode !== 'STOCKED')
  if (baseline.value !== null && !needsCatalogSave && stockChanged.value) {
    savedCatalogItem.value = baseline.value
    await applyStockChange(baseline.value)
    return
  }

  // Si l'article vient déjà d'être enregistré avant une demande de mot de passe sur le stock, on ne le renvoie pas deux fois.
  if (savedCatalogItem.value !== null && stockChanged.value) {
    await applyStockChange(savedCatalogItem.value)
    return
  }

  const payload = withCost.value
    ? checked.payload
    : { ...checked.payload, purchase_cost: baseline.value?.purchase_cost ?? null }
  const base = baseline.value
  await afterCatalogOutcome(
    await mutation.submit(
      base === null
        ? {
            name: 'CreateCatalogItem',
            route: { method: 'POST', path: '/catalog/items' },
            payload,
          }
        : {
            name: 'UpdateCatalogItem',
            route: {
              method: 'PATCH',
              path: `/catalog/items/${encodeURIComponent(base.id)}`,
              expectedVersion: 'entity',
            },
            payload,
            expectedVersion: base.version,
          },
    ),
  )
}

async function retry(): Promise<void> {
  if (saving.value) return
  await afterCatalogOutcome(await mutation.retry())
}

async function onStockPasswordConfirmed(): Promise<void> {
  const target = savedCatalogItem.value ?? baseline.value
  if (target === null) return
  finishStockOutcome(target, await stockCommand.passwordConfirmed())
}
</script>

<template>
  <form
    novalidate
    :aria-labelledby="`${prefix}-titre`"
    class="space-y-4 rounded-xl border-2 border-primary bg-surface p-4 sm:p-5"
    @submit.prevent="submit"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 :id="`${prefix}-titre`" class="text-lg font-semibold">
        {{ props.item === null ? 'Nouvel article' : props.item.name }}
      </h2>
      <AppButton variant="ghost" :disabled="saving" @click="emit('cancel')">Fermer</AppButton>
    </div>

    <ErrorSummary ref="summaryBox" :errors="summary" />

    <StateMessage v-if="needsReload" state="conflict" title="L’article a changé entre-temps">
      <p>
        Quelqu’un a modifié cet article pendant votre saisie. Votre saisie est conservée.
        <template v-if="props.latest">
          Version actuelle : prix {{ formatMoney(props.latest.sale_price) }},
          {{ props.latest.active ? 'actif' : 'désactivé' }}.</template
        >
      </p>
      <template #action>
        <AppButton v-if="props.latest" variant="primary" @click="adoptLatest"
          >Garder ma saisie sur la version actuelle</AppButton
        >
        <AppButton v-else variant="secondary" @click="emit('reload')">Relire l’article</AppButton>
      </template>
    </StateMessage>

    <StateMessage v-if="failure" :state="failure.state" :title="failure.title">
      {{ mutation.failureMessage.value }}
      <template v-if="failure.retry" #action>
        <AppButton variant="secondary" :pending="saving" @click="retry"
          >Réessayer l’enregistrement</AppButton
        >
      </template>
    </StateMessage>

    <!-- Bloc stock direct (visible pour tout produit hors prestation) -->
    <div v-if="canHaveStock" class="space-y-3 rounded-xl border border-gold bg-canvas p-4">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3 class="text-base font-semibold text-ink">Quantité en stock</h3>
        <p v-if="props.item !== null" class="text-sm text-muted">
          Actuel :
          <strong class="tabular-nums text-ink">{{ quantityLabel(currentOnHand) }}</strong>
          <template v-if="currentReserved !== '0.000'">
            · réservé : <strong class="tabular-nums">{{ quantityLabel(currentReserved) }}</strong>
            · disponible :
            <strong class="tabular-nums">{{ quantityLabel(currentAvailable) }}</strong></template
          >
        </p>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <SelectField
          v-if="props.stockLocations.length > 1"
          v-model="stockLocationId"
          label="Emplacement"
          :options="locationOptions"
          :control-id="`${prefix}-stockLocation`"
          :disabled="saving"
        />
        <SelectField
          v-if="existingLots.length > 0"
          v-model="selectedLotId"
          label="Lot concerné"
          :options="lotOptions"
          placeholder="Choisir le lot"
          :control-id="`${prefix}-stockLot`"
          :error="stockErrors.lot ?? null"
          :disabled="saving"
        />
      </div>

      <div class="flex items-end gap-2">
        <AppButton
          variant="secondary"
          :disabled="saving"
          accessible-name="Diminuer la quantité en stock de 1"
          @click="stepStock(-1)"
          >−</AppButton
        >
        <div class="grow">
          <TextField
            v-model="stockQuantity"
            :label="
              props.item === null
                ? 'Quantité disponible initiale (facultatif)'
                : 'Quantité disponible / en stock'
            "
            inputmode="decimal"
            placeholder="0"
            :control-id="fieldId('stockQuantity')"
            :error="stockErrors.quantity ?? null"
            :disabled="saving"
          />
        </div>
        <AppButton
          variant="secondary"
          :disabled="saving"
          accessible-name="Augmenter la quantité en stock de 1"
          @click="stepStock(1)"
          >+</AppButton
        >
      </div>

      <p v-if="liveStockPreview" class="text-sm font-medium text-primary">
        {{ liveStockPreview }}
      </p>

      <div v-if="needsInitialLotFields" class="grid gap-3 sm:grid-cols-2">
        <TextField
          v-model="stockBatchNumber"
          label="Numéro de lot"
          :maxlength="BATCH_NUMBER_MAX"
          :control-id="`${prefix}-stockBatch`"
          :error="stockErrors.batchNumber ?? null"
          :disabled="saving"
          required
        />
        <DateField
          v-model="stockExpiresOn"
          label="Date d’expiration"
          :control-id="`${prefix}-stockExpiry`"
          :error="stockErrors.expiresOn ?? null"
          :disabled="saving"
          required
        />
      </div>
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <TextField
        :model-value="form.reference"
        label="Référence"
        :control-id="fieldId('reference')"
        :maxlength="CATALOG_TEXT_LIMITS.reference"
        :error="errors.reference ?? null"
        required
        @update:model-value="set('reference', $event)"
      />
      <TextField
        :model-value="form.name"
        label="Nom"
        :control-id="fieldId('name')"
        :maxlength="CATALOG_TEXT_LIMITS.name"
        :error="errors.name ?? null"
        required
        @update:model-value="set('name', $event)"
      />
      <SelectField
        :model-value="form.categoryCode"
        label="Catégorie"
        :options="categoryOptions"
        :control-id="fieldId('categoryCode')"
        :error="errors.categoryCode ?? null"
        required
        @update:model-value="set('categoryCode', $event)"
      />
      <SelectField
        :model-value="form.stockMode"
        label="Mode de stock"
        :options="stockOptions"
        :control-id="fieldId('stockMode')"
        :error="errors.stockMode ?? null"
        required
        @update:model-value="set('stockMode', $event as CatalogItemsStockMode | null)"
      />
      <TextField
        :model-value="form.brand"
        label="Marque"
        :control-id="fieldId('brand')"
        :maxlength="CATALOG_TEXT_LIMITS.brand"
        :error="errors.brand ?? null"
        @update:model-value="set('brand', $event)"
      />
      <TextField
        :model-value="form.model"
        label="Modèle"
        :control-id="fieldId('model')"
        :maxlength="CATALOG_TEXT_LIMITS.model"
        :error="errors.model ?? null"
        @update:model-value="set('model', $event)"
      />
      <SelectField
        :model-value="form.unitCode"
        label="Unité"
        hint="Une paire reste une paire : elle n’est jamais convertie en deux unités."
        :options="unitOptions"
        :control-id="fieldId('unitCode')"
        :error="errors.unitCode ?? null"
        required
        @update:model-value="setUnit($event)"
      />
      <MoneyField
        ref="priceField"
        :model-value="form.salePrice"
        label="Prix de vente TTC"
        field="sale_price"
        :control-id="fieldId('salePrice')"
        :error="errors.salePrice ?? null"
        required
        @update:model-value="set('salePrice', $event)"
      />
      <MoneyField
        v-if="withCost"
        ref="costField"
        :model-value="form.purchaseCost"
        label="Coût d’achat (facultatif)"
        field="purchase_cost"
        hint="Inconnu : laisser vide (jamais 0). Visible seulement par la gérante."
        :control-id="fieldId('purchaseCost')"
        :error="errors.purchaseCost ?? null"
        @update:model-value="set('purchaseCost', $event)"
      />
      <SelectField
        :model-value="form.taxRuleId"
        label="Règle fiscale"
        placeholder="Aucune règle fiscale"
        hint="Une règle n’est appliquée aux documents que si elle est active et validée."
        :options="taxOptions"
        :control-id="fieldId('taxRuleId')"
        :error="errors.taxRuleId ?? null"
        @update:model-value="set('taxRuleId', $event)"
      />
      <DecimalField
        v-if="form.stockMode === 'STOCKED'"
        ref="thresholdField"
        :model-value="form.lowStockThreshold"
        kind="quantity"
        field="low_stock_threshold"
        label="Seuil de stock bas (facultatif)"
        :control-id="fieldId('lowStockThreshold')"
        :error="errors.lowStockThreshold ?? null"
        @update:model-value="set('lowStockThreshold', $event)"
      />
      <TextField
        v-if="form.requiresExpiry"
        :model-value="form.expiryAlertDays"
        label="Délai d’alerte de péremption, en jours (facultatif)"
        inputmode="numeric"
        :control-id="fieldId('expiryAlertDays')"
        :error="errors.expiryAlertDays ?? null"
        @update:model-value="set('expiryAlertDays', $event)"
      />
    </div>

    <div class="space-y-1">
      <CheckboxField
        :model-value="form.quantityIntegerOnly"
        label="Quantité entière seulement"
        :control-id="fieldId('quantityIntegerOnly')"
        :error="errors.quantityIntegerOnly ?? null"
        @update:model-value="set('quantityIntegerOnly', $event)"
      />
      <CheckboxField
        :model-value="form.requiresExpiry"
        label="Lot et date d’expiration obligatoires (périssable)"
        :control-id="fieldId('requiresExpiry')"
        :error="errors.requiresExpiry ?? null"
        @update:model-value="set('requiresExpiry', $event)"
      />
      <CheckboxField
        :model-value="form.active"
        label="Article actif (proposé sur les factures)"
        :control-id="fieldId('active')"
        :error="errors.active ?? null"
        @update:model-value="set('active', $event)"
      />
      <CheckboxField
        :model-value="form.publicVisibility"
        label="Visible sur le site public"
        hint="Autorise une fiche du showroom pour cet article ; la fiche se prépare dans Communication."
        :control-id="fieldId('publicVisibility')"
        :error="errors.publicVisibility ?? null"
        @update:model-value="set('publicVisibility', $event)"
      />
    </div>

    <div class="flex flex-wrap gap-3">
      <AppButton type="submit" :pending="saving" pending-label="Enregistrement en cours…">{{
        props.item === null ? 'Créer l’article' : 'Enregistrer l’article'
      }}</AppButton>
      <AppButton variant="ghost" :disabled="saving" @click="emit('cancel')">Annuler</AppButton>
    </div>

    <PasswordConfirmDialog
      :open="stockCommand.askingPassword.value"
      action="La mise à jour du stock depuis le catalogue"
      @confirmed="onStockPasswordConfirmed"
      @cancel="stockCommand.askingPassword.value = false"
    />
  </form>
</template>
