<script setup lang="ts">
/**
 * Panneau d'action rapide sur le stock (utilisé dans `/stock`) :
 *  - Mode `supply` (Approvisionner) : 1 étape simple (choisir le produit + quantité reçue) qui crée
 *    et valide automatiquement une réception fournisseur (ou un mouvement d'ouverture/ajustement si
 *    aucun fournisseur n'est configuré) ;
 *  - Mode `update` (Mettre à jour le stock) : saisir directement la nouvelle quantité en stock (calcul
 *    automatique de l'écart signé ou stock initial si aucune position) ou enregistrer une casse.
 *
 * Toutes les écritures passent par les commandes officielles du serveur (journal append-only,
 * idempotence, confirmation de mot de passe 423 transparente).
 */
import { computed, ref, watch } from 'vue'

import { clinicToday } from '@/app/clinicTime'
import type { MutationOutcome } from '@/app/services/mutations'
import StateMessage from '@/components/feedback/StateMessage.vue'
import DateField from '@/components/form/DateField.vue'
import MoneyField from '@/components/form/MoneyField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextField from '@/components/form/TextField.vue'
import PasswordConfirmDialog from '@/components/session/PasswordConfirmDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import type {
  CatalogItem,
  CatalogItemResponse,
  GoodsReceiptResponse,
  StockAvailability,
  StockLocation,
  Supplier,
} from '@/domain/contracts/generated'
import {
  buildMovementPayload,
  quantityLabel,
  REASON_MAX_LENGTH,
  validateMovement,
} from '@/domain/inventory/delivery'
import { buildOpeningStockPayload } from '@/domain/inventory/opening'
import {
  BATCH_NUMBER_MAX,
  buildReceiptDraftRequest,
  buildValidateRequest,
  DELIVERY_REFERENCE_MAX,
} from '@/domain/inventory/purchasing'
import {
  buildEnableStockTrackingPayload,
  defaultSupplyReference,
  editableQuantity,
  formatSignedDelta,
  matchesProductSearch,
  parsePositiveStockQuantity,
  parseTargetStockQuantity,
  planDirectStockUpdate,
  QUICK_ADJUSTMENT_REASONS,
  QUICK_BREAKAGE_REASONS,
  signedDeltaOf,
} from '@/domain/inventory/quickStock'
import { centralAvailable } from '@/domain/inventory/stock'
import { currentInstant } from '@/domain/patients/visits'
import { Quantity } from '@/domain/values/decimal'
import { newUlid } from '@/domain/values/ulid'

import { useStockCommand } from './useStockCommand'

const props = withDefaults(
  defineProps<{
    mode: 'supply' | 'update'
    initialItemId: string | null
    items: readonly CatalogItem[]
    positions: readonly StockAvailability[]
    locations: readonly StockLocation[]
    suppliers: readonly Supplier[]
    canReceive: boolean
    canAdjust: boolean
    canManageCatalog?: boolean
    withCost: boolean
  }>(),
  { canManageCatalog: false },
)

const emit = defineEmits<{ done: [message: string]; cancel: [] }>()

const today = clinicToday().toString()
const command = useStockCommand(
  'Cette opération exige l’autorisation de la gérante. Demandez l’autorisation depuis l’écran Casse ou ajustement.',
)
const { mutation, message } = command
const saving = computed(() => mutation.state.value === 'saving')

const itemQuery = ref('')
const itemId = ref<string | null>(props.initialItemId)
const locationId = ref<string | null>(props.locations[0]?.id ?? null)
const supplierId = ref<string | null>(props.suppliers[0]?.id ?? null)
const supplierReference = ref(defaultSupplyReference())
const unitCost = ref<number | null>(null)

// Champs communs / mode Approvisionnement
const supplyQuantity = ref('')
const batchNumber = ref('')
const expiresOn = ref<string | null>(null)

// Champs mode Mise à jour
const updateKind = ref<'target' | 'breakage'>('target')
const targetQuantity = ref('')
const breakageQuantity = ref('')
const selectedLotId = ref<string | null>(null)
const reason = ref<string>(QUICK_ADJUSTMENT_REASONS[0])

// Erreurs locales & reprise 423 sans recréer de brouillon en double
const fieldErrors = ref<{
  item?: string | undefined
  location?: string | undefined
  quantity?: string | undefined
  lot?: string | undefined
  batchNumber?: string | undefined
  expiresOn?: string | undefined
  reason?: string | undefined
}>({})
const infoNote = ref<string | null>(null)
const pendingReceiptId = ref<string | null>(null)
const upgradedItem = ref<CatalogItem | null>(null)
const pendingSuccessText = ref<string>('')

const itemMap = computed(() => new Map(props.items.map((item) => [item.id, item])))
const selectedItem = computed(() => {
  if (itemId.value === null) return null
  if (upgradedItem.value?.id === itemId.value) return upgradedItem.value
  return itemMap.value.get(itemId.value) ?? null
})

const filteredItemOptions = computed(() => {
  const query = itemQuery.value.trim()
  return props.items
    .filter(
      (item) =>
        item.id === itemId.value ||
        query === '' ||
        matchesProductSearch(`${item.name} ${item.reference}`, query),
    )
    .map((item) => ({ value: item.id, label: `${item.name} (${item.reference})` }))
})

const locationOptions = computed(() =>
  props.locations.map((loc) => ({ value: loc.id, label: `${loc.name} (${loc.code})` })),
)
const supplierOptions = computed(() =>
  props.suppliers.map((sup) => ({ value: sup.id, label: sup.name })),
)

const currentPosition = computed<StockAvailability | null>(() => {
  if (itemId.value === null || locationId.value === null) return null
  return (
    props.positions.find(
      (row) => row.item_id === itemId.value && row.location_id === locationId.value,
    ) ?? null
  )
})

const existingLots = computed(() => currentPosition.value?.lots ?? [])
const sellableLots = computed(() => existingLots.value.filter((lot) => lot.status === 'SELLABLE'))
const needsLotOnSupply = computed(
  () => (selectedItem.value?.requires_expiry ?? false) || existingLots.value.length > 0,
)
const selectedLot = computed(
  () => existingLots.value.find((lot) => lot.lot_id === selectedLotId.value) ?? null,
)
const lotOptions = computed(() =>
  existingLots.value.map((lot) => ({
    value: lot.lot_id,
    label: `Lot ${lot.batch_number}${lot.expires_on ? ` (exp. ${lot.expires_on.split('-').reverse().join('/')})` : ''} — ${quantityLabel(lot.on_hand)} en stock`,
  })),
)

const currentOnHand = computed(() => {
  if (selectedLot.value !== null) return selectedLot.value.on_hand
  return currentPosition.value?.on_hand ?? '0.000'
})

const currentAvailable = computed(() => {
  if (selectedLot.value !== null) {
    return centralAvailable(
      Quantity.of(selectedLot.value.on_hand),
      Quantity.of(selectedLot.value.reserved),
      Quantity.of(selectedLot.value.offline_allocated),
    ).canonical()
  }
  return currentPosition.value?.central_available ?? '0.000'
})

const currentReserved = computed(() => {
  if (selectedLot.value !== null) return selectedLot.value.reserved
  return currentPosition.value?.reserved ?? '0.000'
})

const liveTargetPreview = computed(() => {
  if (selectedItem.value === null) return null
  const parsed = parseTargetStockQuantity(
    targetQuantity.value,
    selectedItem.value.quantity_integer_only,
  )
  if (!parsed.ok) return null
  if (currentPosition.value === null) {
    return parsed.value.isZero()
      ? 'Aucune modification (stock à 0).'
      : `Stock initial enregistré : ${quantityLabel(parsed.value.canonical())}.`
  }
  const delta = signedDeltaOf(currentOnHand.value, parsed.value)
  if (delta.isZero()) {
    return `Aucune modification (reste à ${quantityLabel(currentOnHand.value)}).`
  }
  return `Écart appliqué : ${formatSignedDelta(delta)} (de ${quantityLabel(currentOnHand.value)} à ${quantityLabel(parsed.value.canonical())}).`
})

function syncDefaultsForItem(): void {
  fieldErrors.value = {}
  infoNote.value = null
  pendingReceiptId.value = null
  upgradedItem.value = null
  // Choisit l'emplacement qui porte déjà la position si disponible, sinon le premier emplacement actif.
  if (itemId.value !== null) {
    const existing = props.positions.find((row) => row.item_id === itemId.value)
    if (existing !== undefined) {
      locationId.value = existing.location_id
    } else if (locationId.value === null) {
      locationId.value = props.locations[0]?.id ?? null
    }
  }
  const lots = currentPosition.value?.lots ?? []
  selectedLotId.value = lots.length === 1 ? (lots[0]?.lot_id ?? null) : null
  targetQuantity.value = editableQuantity(currentOnHand.value)
  breakageQuantity.value = ''
  supplyQuantity.value = ''
  batchNumber.value = ''
  expiresOn.value = null
  unitCost.value = selectedItem.value?.purchase_cost ?? null
  supplierReference.value = defaultSupplyReference()
  updateKind.value = 'target'
  reason.value = QUICK_ADJUSTMENT_REASONS[0]
}

watch(
  () => [props.mode, props.initialItemId] as const,
  ([, nextItem]) => {
    itemId.value = nextItem
    syncDefaultsForItem()
  },
  { immediate: true },
)

watch(itemId, () => {
  syncDefaultsForItem()
})

watch(
  () => props.locations,
  (list) => {
    if (locationId.value === null && list.length > 0) locationId.value = list[0]?.id ?? null
  },
  { immediate: true },
)

watch(
  () => props.suppliers,
  (list) => {
    if (supplierId.value === null && list.length > 0) supplierId.value = list[0]?.id ?? null
  },
  { immediate: true },
)

watch(selectedLotId, () => {
  if (props.mode === 'update' && updateKind.value === 'target') {
    targetQuantity.value = editableQuantity(currentOnHand.value)
  }
})

function switchUpdateKind(next: 'target' | 'breakage'): void {
  updateKind.value = next
  fieldErrors.value = {}
  infoNote.value = null
  reason.value = next === 'breakage' ? QUICK_BREAKAGE_REASONS[0] : QUICK_ADJUSTMENT_REASONS[0]
}

function stepTarget(delta: number): void {
  const current = Number(targetQuantity.value.replace(',', '.'))
  const base = Number.isFinite(current) ? current : Number(currentOnHand.value)
  const next = Math.max(0, Math.round((base + delta) * 1000) / 1000)
  targetQuantity.value = String(next)
  if (fieldErrors.value.quantity !== undefined) {
    fieldErrors.value = { ...fieldErrors.value, quantity: undefined }
  }
}

function pickExistingLot(batch: string, expiry: string | null): void {
  batchNumber.value = batch
  expiresOn.value = expiry
  fieldErrors.value = { ...fieldErrors.value, batchNumber: undefined, expiresOn: undefined }
}

function finishOutcome(outcome: MutationOutcome): void {
  if (outcome.kind === 'synced') {
    const doneMessage = pendingSuccessText.value || 'Stock mis à jour sur le serveur.'
    mutation.reset()
    pendingReceiptId.value = null
    upgradedItem.value = null
    emit('done', doneMessage)
    return
  }
  if (outcome.kind === 'reauthentication-required') return
  const fields = command.fields.value
  const next: typeof fieldErrors.value = {}
  if (fields['signed_quantity'] !== undefined) next.quantity = fields['signed_quantity']
  if (fields['lines.0.quantity'] !== undefined) next.quantity = fields['lines.0.quantity']
  if (fields['lot_id'] !== undefined) next.lot = fields['lot_id']
  if (fields['lines.0.lot.batch_number'] !== undefined) {
    next.batchNumber = fields['lines.0.lot.batch_number']
  }
  if (fields['lines.0.lot.expires_on'] !== undefined) {
    next.expiresOn = fields['lines.0.lot.expires_on']
  }
  if (fields['reason'] !== undefined) next.reason = fields['reason']
  fieldErrors.value = next
}

/** Active automatiquement `stock_mode: 'STOCKED'` si le produit n'était pas encore suivi en stock. */
async function ensureStockTracked(item: CatalogItem): Promise<CatalogItem | null> {
  if (item.stock_mode === 'STOCKED') return item
  if (upgradedItem.value?.id === item.id) return upgradedItem.value
  if (!props.canManageCatalog) {
    fieldErrors.value = {
      item: 'Ce produit n’est pas encore suivi en stock : demandez à la gérante d’activer son suivi.',
    }
    return null
  }
  const payload = buildEnableStockTrackingPayload(item, props.withCost)
  if (payload === null) {
    fieldErrors.value = {
      item: 'Ce type d’article ne peut pas être suivi en stock (prestation).',
    }
    return null
  }
  const outcome = await command.send({
    name: 'UpdateCatalogItem',
    route: {
      method: 'PATCH',
      path: `/catalog/items/${encodeURIComponent(item.id)}`,
      expectedVersion: 'entity',
    },
    payload,
    expectedVersion: item.version,
  })
  if (outcome.kind !== 'synced') {
    finishOutcome(outcome)
    return null
  }
  const updated = (outcome.result as CatalogItemResponse).data
  upgradedItem.value = updated
  mutation.reset()
  return updated
}

async function submitSupply(): Promise<void> {
  fieldErrors.value = {}
  infoNote.value = null
  const current = selectedItem.value
  if (current === null) {
    fieldErrors.value = { item: 'Choisissez le produit à approvisionner.' }
    return
  }
  if (locationId.value === null) {
    fieldErrors.value = { location: 'Aucun emplacement de stock actif.' }
    return
  }
  const qty = parsePositiveStockQuantity(supplyQuantity.value, current.quantity_integer_only)
  if (!qty.ok) {
    fieldErrors.value = { quantity: qty.message }
    return
  }
  const trimmedBatch = batchNumber.value.trim()
  const lotErrors: typeof fieldErrors.value = {}
  if (current.requires_expiry) {
    if (trimmedBatch === '')
      lotErrors.batchNumber = 'Numéro de lot obligatoire (article périssable).'
    if (expiresOn.value === null || expiresOn.value === '') {
      lotErrors.expiresOn = 'Date d’expiration obligatoire (article périssable).'
    }
  } else if (existingLots.value.length > 0 && trimmedBatch === '') {
    lotErrors.batchNumber = 'Cet article est suivi par lots : indiquez ou choisissez un lot.'
  } else if (trimmedBatch === '' && expiresOn.value !== null && expiresOn.value !== '') {
    lotErrors.batchNumber = 'Indiquez le numéro de lot avec la date d’expiration.'
  }
  if (Object.keys(lotErrors).length > 0) {
    fieldErrors.value = lotErrors
    return
  }

  const item = await ensureStockTracked(current)
  if (item === null) return

  const label = item.name
  pendingSuccessText.value = `Approvisionnement enregistré : +${quantityLabel(qty.value.canonical())} ajouté(s) au stock de ${label}.`

  // Voie 1 : réception fournisseur validée en 1 flux (si fournisseur actif et droit stock.receive).
  if (props.canReceive && supplierId.value !== null) {
    const confirmLines = [
      {
        position: 1,
        batchNumber: trimmedBatch,
        expiresOn: expiresOn.value,
        unitCost: unitCost.value,
      },
    ]
    let receiptId = pendingReceiptId.value
    if (receiptId === null) {
      const refCode = supplierReference.value.trim() || defaultSupplyReference()
      const draftBody = buildReceiptDraftRequest({
        form: {
          supplierId: supplierId.value,
          locationId: locationId.value,
          supplierReference: refCode,
          receivedOn: today,
          notes: 'Approvisionnement rapide depuis la page Stock',
          lines: [
            {
              key: 'line-1',
              itemId: item.id,
              quantity: qty.value.canonical(),
              unitCost: unitCost.value,
            },
          ],
        },
        today,
        nowInstant: currentInstant(),
      })
      const draftOutcome = await command.send({
        name: 'SaveGoodsReceiptDraft',
        route: { method: 'POST', path: '/goods-receipts' },
        payload: draftBody,
      })
      if (draftOutcome.kind !== 'synced') {
        finishOutcome(draftOutcome)
        return
      }
      receiptId = (draftOutcome.result as GoodsReceiptResponse).data.id
      pendingReceiptId.value = receiptId
      mutation.reset()
    }
    const validateOutcome = await command.send({
      name: 'ValidateGoodsReceipt',
      route: { method: 'POST', path: `/goods-receipts/${encodeURIComponent(receiptId)}/validate` },
      payload: buildValidateRequest(confirmLines),
    })
    finishOutcome(validateOutcome)
    return
  }

  // Voie 2 : sans fournisseur actif (ou sans droit stock.receive) -> stock initial ou mouvement d'entrée.
  if (!props.canAdjust) {
    fieldErrors.value = {
      item: 'Créez d’abord un fournisseur dans « Fournisseurs » pour enregistrer une réception.',
    }
    return
  }
  const nowInstant = currentInstant()
  if (currentPosition.value === null) {
    const outcome = await command.send({
      name: 'RegisterOpeningStock',
      route: { method: 'POST', path: '/stock/opening', expectedVersion: 'omitted' },
      payload: buildOpeningStockPayload({
        countedAt: nowInstant,
        reason: 'Approvisionnement en stock',
        lines: [
          {
            movementId: newUlid(),
            lotId: newUlid(),
            itemId: item.id,
            locationId: locationId.value,
            quantity: qty.value.canonical(),
            batchNumber: trimmedBatch,
            expiresOn: expiresOn.value,
            unitCost: unitCost.value,
          },
        ],
      }),
    })
    finishOutcome(outcome)
    return
  }
  const matchedLot =
    trimmedBatch === ''
      ? null
      : (existingLots.value.find((entry) => entry.batch_number === trimmedBatch) ?? null)
  const outcome = await command.send({
    name: 'RegisterStockMovement',
    payload: buildMovementPayload({
      movementId: mutation.effectId('movement_id'),
      itemId: item.id,
      positionId: currentPosition.value.stock_position_id,
      lotId: matchedLot?.lot_id ?? null,
      kind: 'ADJUSTMENT',
      signedQuantity: qty.value,
      approvalId: command.approvalId.value,
      reason: 'Approvisionnement en stock',
      occurredAt: nowInstant,
    }),
    expectedVersion: null,
  })
  finishOutcome(outcome)
}

async function submitUpdate(): Promise<void> {
  fieldErrors.value = {}
  infoNote.value = null
  const item = selectedItem.value
  if (item === null) {
    fieldErrors.value = { item: 'Choisissez le produit à mettre à jour.' }
    return
  }
  if (locationId.value === null) {
    fieldErrors.value = { location: 'Aucun emplacement de stock actif.' }
    return
  }

  if (updateKind.value === 'breakage') {
    if (currentPosition.value === null) {
      fieldErrors.value = { quantity: 'Cet article n’a aucun stock à retirer.' }
      return
    }
    const checked = validateMovement(
      {
        kind: 'BREAKAGE',
        quantity: breakageQuantity.value,
        direction: 'out',
        reason: reason.value,
      },
      {
        available: currentAvailable.value,
        integerOnly: item.quantity_integer_only,
        lotRequired: existingLots.value.length > 0,
        lotChosen: selectedLotId.value !== null,
      },
    )
    if (!checked.ok) {
      fieldErrors.value = {
        quantity: checked.errors.quantity,
        lot: checked.errors.lot,
        reason: checked.errors.reason,
      }
      return
    }
    pendingSuccessText.value = `Casse ou perte enregistrée (${quantityLabel(checked.signedQuantity.canonical())}) pour ${item.name}.`
    const outcome = await command.send({
      name: 'RegisterStockMovement',
      payload: buildMovementPayload({
        movementId: mutation.effectId('movement_id'),
        itemId: item.id,
        positionId: currentPosition.value.stock_position_id,
        lotId: selectedLotId.value,
        kind: 'BREAKAGE',
        signedQuantity: checked.signedQuantity,
        approvalId: command.approvalId.value,
        reason: checked.reason,
        occurredAt: currentInstant(),
      }),
      expectedVersion: null,
    })
    finishOutcome(outcome)
    return
  }

  const plan = planDirectStockUpdate({
    item,
    position: currentPosition.value,
    lotId: selectedLotId.value,
    targetText: targetQuantity.value,
    reason: reason.value,
    batchNumber: batchNumber.value,
    expiresOn: expiresOn.value,
  })
  if (!plan.ok) {
    fieldErrors.value = plan.errors
    return
  }
  if (plan.action === 'noop') {
    infoNote.value = `Le stock de ${item.name} est déjà à ${quantityLabel(currentOnHand.value)}.`
    return
  }
  if (plan.action === 'opening') {
    const trackedItem = await ensureStockTracked(item)
    if (trackedItem === null) return
    pendingSuccessText.value = `Stock de ${trackedItem.name} défini à ${quantityLabel(plan.quantity)}.`
    const outcome = await command.send({
      name: 'RegisterOpeningStock',
      route: { method: 'POST', path: '/stock/opening', expectedVersion: 'omitted' },
      payload: buildOpeningStockPayload({
        countedAt: currentInstant(),
        reason: plan.reason,
        lines: [
          {
            movementId: newUlid(),
            lotId: newUlid(),
            itemId: trackedItem.id,
            locationId: locationId.value,
            quantity: plan.quantity,
            batchNumber: plan.lot?.batchNumber ?? '',
            expiresOn: plan.lot?.expiresOn ?? null,
            unitCost: trackedItem.purchase_cost ?? null,
          },
        ],
      }),
    })
    finishOutcome(outcome)
    return
  }

  const parsedTarget = parseTargetStockQuantity(targetQuantity.value, item.quantity_integer_only)
  const newLabel = parsedTarget.ok ? quantityLabel(parsedTarget.value.canonical()) : ''
  pendingSuccessText.value = `Stock de ${item.name} mis à jour : ${newLabel} (${formatSignedDelta(plan.signedQuantity)}).`
  const outcome = await command.send({
    name: 'RegisterStockMovement',
    payload: buildMovementPayload({
      movementId: mutation.effectId('movement_id'),
      itemId: item.id,
      positionId: plan.positionId,
      lotId: plan.lotId,
      kind: 'ADJUSTMENT',
      signedQuantity: plan.signedQuantity,
      approvalId: command.approvalId.value,
      reason: plan.reason,
      occurredAt: currentInstant(),
    }),
    expectedVersion: null,
  })
  finishOutcome(outcome)
}

async function onSubmit(): Promise<void> {
  if (saving.value) return
  if (props.mode === 'supply') await submitSupply()
  else await submitUpdate()
}

async function onPasswordConfirmed(): Promise<void> {
  finishOutcome(await command.passwordConfirmed())
}
</script>

<template>
  <section
    aria-labelledby="titre-action-rapide-stock"
    class="space-y-4 rounded-xl border-2 border-primary bg-surface p-4 shadow-card sm:p-5"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id="titre-action-rapide-stock" class="text-lg font-semibold text-ink">
          <template v-if="mode === 'supply'">
            {{
              selectedItem
                ? `Approvisionner : ${selectedItem.name}`
                : 'Approvisionner le stock (entrée de marchandise)'
            }}
          </template>
          <template v-else>
            {{
              selectedItem
                ? `Mettre à jour le stock : ${selectedItem.name}`
                : 'Mettre à jour le stock d’un produit'
            }}
          </template>
        </h2>
        <p class="text-sm text-muted">
          <template v-if="mode === 'supply'">
            Choisissez le produit et indiquez simplement la quantité reçue : elle s’ajoute aussitôt
            au stock.
          </template>
          <template v-else>
            Saisissez directement la quantité réelle en stock (ou enregistrez une casse) : l’écart
            est calculé automatiquement.
          </template>
        </p>
      </div>
      <AppButton variant="ghost" :disabled="saving" @click="emit('cancel')">Fermer</AppButton>
    </div>

    <StateMessage v-if="infoNote" state="empty" :title="infoNote" />
    <StateMessage v-if="message" state="error" title="Opération non enregistrée">
      {{ message }}
    </StateMessage>

    <form novalidate class="space-y-4" @submit.prevent="onSubmit">
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="space-y-2 sm:col-span-2">
          <TextField
            v-if="items.length > 5"
            v-model="itemQuery"
            label="Filtrer les produits"
            type="search"
            control-id="action-stock-filtre-produit"
            placeholder="Nom ou référence…"
          />
          <SelectField
            v-model="itemId"
            label="Produit"
            :options="filteredItemOptions"
            placeholder="Choisir le produit"
            control-id="action-stock-produit"
            :error="fieldErrors.item ?? null"
            :disabled="saving"
            required
          />
        </div>

        <SelectField
          v-if="locations.length > 1"
          v-model="locationId"
          label="Emplacement"
          :options="locationOptions"
          control-id="action-stock-emplacement"
          :error="fieldErrors.location ?? null"
          :disabled="saving"
          required
        />
      </div>

      <!-- Résumé du stock actuel du produit choisi -->
      <div
        v-if="selectedItem !== null"
        class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-canvas px-3.5 py-2.5 text-sm"
      >
        <span class="font-medium text-ink">
          Stock actuel : <strong class="tabular-nums">{{ quantityLabel(currentOnHand) }}</strong>
        </span>
        <span v-if="currentReserved !== '0.000'" class="text-muted">
          dont <strong class="tabular-nums">{{ quantityLabel(currentReserved) }}</strong> réservé(s)
          · disponible :
          <strong class="tabular-nums">{{ quantityLabel(currentAvailable) }}</strong>
        </span>
        <span v-else-if="selectedItem.stock_mode !== 'STOCKED'" class="text-muted">
          (non encore suivi en stock — valider activera automatiquement le suivi de stock)
        </span>
        <span v-else-if="currentPosition === null" class="text-muted">
          (aucun stock enregistré pour le moment)
        </span>
      </div>

      <!-- MODE 1 : APPROVISIONNEMENT SIMPLE -->
      <template v-if="mode === 'supply'">
        <TextField
          v-model="supplyQuantity"
          label="Quantité entrée en stock"
          inputmode="decimal"
          placeholder="Ex. : 10"
          hint="Quantité qui vient d’arriver et s’ajoute au stock actuel."
          control-id="action-stock-quantite-entree"
          :error="fieldErrors.quantity ?? null"
          :disabled="saving"
          required
        />

        <div v-if="needsLotOnSupply" class="space-y-3 rounded-lg border border-line bg-canvas p-3">
          <p class="text-sm font-medium text-ink">
            Lot{{
              selectedItem?.requires_expiry ? ' et date d’expiration (article périssable)' : ''
            }}
          </p>
          <div v-if="sellableLots.length > 0" class="flex flex-wrap gap-2">
            <button
              v-for="lot in sellableLots"
              :key="lot.lot_id"
              type="button"
              class="inline-flex min-h-9 items-center rounded-full border border-line bg-surface px-3 text-xs font-medium text-ink hover:border-primary"
              @click="pickExistingLot(lot.batch_number, lot.expires_on)"
            >
              Reprendre lot {{ lot.batch_number }}
            </button>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <TextField
              v-model="batchNumber"
              label="Numéro de lot"
              :maxlength="BATCH_NUMBER_MAX"
              control-id="action-stock-lot"
              :error="fieldErrors.batchNumber ?? null"
              :disabled="saving"
              required
            />
            <DateField
              v-model="expiresOn"
              label="Date d’expiration"
              control-id="action-stock-expiration"
              :error="fieldErrors.expiresOn ?? null"
              :disabled="saving"
            />
          </div>
        </div>

        <details class="rounded-lg border border-line bg-canvas p-3">
          <summary class="cursor-pointer text-sm font-medium text-ink">
            Détails fournisseur, référence et coût (facultatif)
          </summary>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            <SelectField
              v-if="canReceive && supplierOptions.length > 0"
              v-model="supplierId"
              label="Fournisseur"
              :options="supplierOptions"
              control-id="action-stock-fournisseur"
              :disabled="saving"
            />
            <TextField
              v-if="canReceive && supplierOptions.length > 0"
              v-model="supplierReference"
              label="Référence de livraison"
              :maxlength="DELIVERY_REFERENCE_MAX"
              control-id="action-stock-reference-bl"
              :disabled="saving"
            />
            <MoneyField
              v-if="withCost"
              v-model="unitCost"
              label="Coût d’achat unitaire (FCFA)"
              field="unit_cost"
              hint="Laisser vide si inconnu."
              control-id="action-stock-cout"
              :disabled="saving"
            />
          </div>
        </details>

        <div class="flex flex-wrap items-center gap-3">
          <AppButton
            type="submit"
            variant="primary"
            :pending="saving"
            pending-label="Ajout au stock…"
            >Ajouter au stock</AppButton
          >
          <AppButton variant="ghost" :disabled="saving" @click="emit('cancel')">Annuler</AppButton>
        </div>
      </template>

      <!-- MODE 2 : MISE À JOUR DIRECTE DU STOCK / CASSE -->
      <template v-else>
        <div
          v-if="currentPosition !== null && currentAvailable !== '0.000'"
          class="flex flex-wrap gap-2"
          role="group"
          aria-label="Type de mise à jour du stock"
        >
          <button
            type="button"
            :aria-pressed="updateKind === 'target'"
            :class="[
              'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors',
              updateKind === 'target'
                ? 'border-primary bg-primary text-primary-contrast'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="switchUpdateKind('target')"
          >
            Définir la nouvelle quantité
          </button>
          <button
            type="button"
            :aria-pressed="updateKind === 'breakage'"
            :class="[
              'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors',
              updateKind === 'breakage'
                ? 'border-danger bg-danger text-white'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="switchUpdateKind('breakage')"
          >
            Casse ou perte
          </button>
        </div>

        <SelectField
          v-if="existingLots.length > 0"
          v-model="selectedLotId"
          label="Lot concerné"
          :options="lotOptions"
          placeholder="Choisir le lot"
          control-id="action-stock-lot-maj"
          :error="fieldErrors.lot ?? null"
          :disabled="saving"
          required
        />

        <template v-if="updateKind === 'target'">
          <div class="space-y-2">
            <div class="flex items-end gap-2">
              <AppButton
                variant="secondary"
                :disabled="saving"
                accessible-name="Diminuer la quantité de 1"
                @click="stepTarget(-1)"
                >−</AppButton
              >
              <div class="grow">
                <TextField
                  v-model="targetQuantity"
                  label="Nouvelle quantité en stock"
                  inputmode="decimal"
                  control-id="action-stock-quantite-cible"
                  :error="fieldErrors.quantity ?? null"
                  :disabled="saving"
                  required
                />
              </div>
              <AppButton
                variant="secondary"
                :disabled="saving"
                accessible-name="Augmenter la quantité de 1"
                @click="stepTarget(1)"
                >+</AppButton
              >
            </div>
            <p v-if="liveTargetPreview" class="text-sm font-medium text-primary">
              {{ liveTargetPreview }}
            </p>
          </div>

          <div
            v-if="currentPosition === null && selectedItem?.requires_expiry"
            class="grid gap-3 rounded-lg border border-line bg-canvas p-3 sm:grid-cols-2"
          >
            <TextField
              v-model="batchNumber"
              label="Numéro de lot"
              :maxlength="BATCH_NUMBER_MAX"
              control-id="action-stock-lot-init"
              :error="fieldErrors.batchNumber ?? null"
              :disabled="saving"
              required
            />
            <DateField
              v-model="expiresOn"
              label="Date d’expiration"
              control-id="action-stock-expiration-init"
              :error="fieldErrors.expiresOn ?? null"
              :disabled="saving"
              required
            />
          </div>
        </template>

        <template v-else>
          <TextField
            v-model="breakageQuantity"
            label="Quantité cassée ou perdue"
            inputmode="decimal"
            :hint="`Au plus ${quantityLabel(currentAvailable)} disponible à retirer.`"
            control-id="action-stock-quantite-casse"
            :error="fieldErrors.quantity ?? null"
            :disabled="saving"
            required
          />
        </template>

        <div class="space-y-2">
          <TextField
            v-model="reason"
            label="Motif"
            :maxlength="REASON_MAX_LENGTH"
            control-id="action-stock-motif"
            :error="fieldErrors.reason ?? null"
            :disabled="saving"
            required
          />
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in updateKind === 'breakage'
                ? QUICK_BREAKAGE_REASONS
                : QUICK_ADJUSTMENT_REASONS"
              :key="preset"
              type="button"
              :class="[
                'inline-flex min-h-9 items-center rounded-full border px-3 text-xs font-medium transition-colors',
                reason === preset
                  ? 'border-primary bg-primary-soft text-ink'
                  : 'border-line bg-canvas text-muted hover:text-ink',
              ]"
              @click="reason = preset"
            >
              {{ preset }}
            </button>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3">
          <AppButton
            type="submit"
            :variant="updateKind === 'breakage' ? 'danger' : 'primary'"
            :pending="saving"
            pending-label="Enregistrement…"
            >{{
              updateKind === 'breakage' ? 'Enregistrer la casse' : 'Enregistrer le nouveau stock'
            }}</AppButton
          >
          <AppButton variant="ghost" :disabled="saving" @click="emit('cancel')">Annuler</AppButton>
        </div>
      </template>
    </form>

    <PasswordConfirmDialog
      :open="command.askingPassword.value"
      :action="mode === 'supply' ? 'L’approvisionnement du stock' : 'La mise à jour du stock'"
      @confirmed="onPasswordConfirmed"
      @cancel="command.askingPassword.value = false"
    />
  </section>
</template>
