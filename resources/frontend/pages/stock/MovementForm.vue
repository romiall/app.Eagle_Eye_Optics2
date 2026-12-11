<script setup lang="ts">
/**
 * Casse et ajustement de stock (I02), module « stock », EN LIGNE, droit `stock.adjust`.
 * Simplifié pour le quotidien :
 *  - Mode par défaut « Définir la nouvelle quantité » : saisissez directement la quantité réelle en
 *    stock, l'écart (+ ou −) est calculé automatiquement (ou crée le stock initial si l'article n'a
 *    pas encore de position) ;
 *  - Mode « Ajouter ou retirer » (+ / −) et « Casse ou perte » disponibles en 1 clic ;
 *  - Pré-sélection automatique si ouvert avec `?article=<id>` ; puces de motifs rapides en 1 clic.
 */
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { getStockAvailability, listStockLocations } from '@/app/services/billing'
import { canOnScreen, moduleOpenOnScreen } from '@/app/session'
import { useUnsavedChangesGuard } from '@/app/unsavedChanges'
import ApprovalRequestDialog from '@/components/approvals/ApprovalRequestDialog.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import DateField from '@/components/form/DateField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextField from '@/components/form/TextField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import PasswordConfirmDialog from '@/components/session/PasswordConfirmDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import { stockMovementSubject } from '@/domain/approvals/approvals'
import type {
  Approval,
  CatalogItem,
  CatalogItemResponse,
  StockAvailability,
  StockLocation,
  StockMovementResponse,
} from '@/domain/contracts/generated'
import {
  buildMovementPayload,
  MOVEMENT_LABELS,
  type MovementKind,
  quantityLabel,
  REASON_MAX_LENGTH,
  validateMovement,
} from '@/domain/inventory/delivery'
import { buildOpeningStockPayload } from '@/domain/inventory/opening'
import { BATCH_NUMBER_MAX } from '@/domain/inventory/purchasing'
import {
  buildEnableStockTrackingPayload,
  editableQuantity,
  formatSignedDelta,
  isStockableCatalogItem,
  matchesProductSearch,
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
import { loadAllCatalogItems } from '@/pages/purchasing/useCatalogItems'
import { useServerRead } from '@/pages/today/useServerRead'

import { useStockCommand } from './useStockCommand'

type SimpleMode = 'target' | 'relative' | 'breakage'

const route = useRoute()
const catalog = useServerRead<CatalogItem[]>(() => loadAllCatalogItems())
const locationRead = useServerRead<StockLocation[]>(listStockLocations)

const mode = ref<SimpleMode>('target')
const itemQuery = ref('')
const itemId = ref<string | null>(
  typeof route.query['article'] === 'string' ? route.query['article'] : null,
)
const upgradedItem = ref<CatalogItem | null>(null)
const locationId = ref<string | null>(null)
const positionId = ref<string | null>(null)
const lotId = ref<string | null>(null)
const direction = ref<'out' | 'in'>('in')
const targetQuantity = ref('')
const quantity = ref('')
const batchNumber = ref('')
const expiresOn = ref<string | null>(null)
const reason = ref<string>(QUICK_ADJUSTMENT_REASONS[0])
const errors = ref<{
  lot?: string | undefined
  quantity?: string | undefined
  reason?: string | undefined
  batchNumber?: string | undefined
  expiresOn?: string | undefined
}>({})
const positions = ref<StockAvailability[]>([])
const positionsState = ref<'idle' | 'loading' | 'ready' | 'failed'>('idle')
const success = ref<string | null>(null)
const infoNote = ref<string | null>(null)
const asking = ref(false)
let occurredAt: string | null = null
let pendingSuccessMessage = ''

const command = useStockCommand(
  'Cette casse ou cet ajustement exige l’autorisation de la gérante pour ce contenu exact. Demandez-la, puis renvoyez le mouvement après son accord.',
)
const { mutation, message, notice, approvalNeeded } = command

const saving = computed(() => mutation.state.value === 'saving')
const allowed = computed(() => canOnScreen('stock.adjust'))
const canManageCatalog = computed(
  () => canOnScreen('catalog.manage') && moduleOpenOnScreen('sales'),
)
const withCost = computed(() => canOnScreen('catalog.purchase_cost.read'))
const canRequest = computed(() => canOnScreen('approval.request') && moduleOpenOnScreen('settings'))
const requestOnly = computed(
  () => !canOnScreen('approval.decide') && command.requestedApproval.value === null,
)
const dirty = computed(
  () =>
    (mode.value !== 'target' && quantity.value.trim() !== '') ||
    (mode.value === 'target' &&
      itemId.value !== null &&
      targetQuantity.value.trim() !== editableQuantity(currentOnHand.value)),
)
useUnsavedChangesGuard(dirty)

const manageableItems = computed(() =>
  (catalog.data.value ?? [])
    .filter((entry) => isStockableCatalogItem(entry))
    .sort((left, right) => left.name.localeCompare(right.name, 'fr')),
)
const itemOptions = computed(() => {
  const query = itemQuery.value.trim()
  return manageableItems.value
    .filter(
      (entry) =>
        entry.id === itemId.value ||
        query === '' ||
        matchesProductSearch(`${entry.name} ${entry.reference}`, query),
    )
    .map((entry) => ({
      value: entry.id,
      label: `${entry.name} (${entry.reference})`,
    }))
})
const item = computed(() => {
  if (itemId.value === null) return null
  if (upgradedItem.value?.id === itemId.value) return upgradedItem.value
  return manageableItems.value.find((entry) => entry.id === itemId.value) ?? null
})
const activeLocations = computed(() => locationRead.data.value ?? [])
const locationNames = computed(
  () => new Map(activeLocations.value.map((location) => [location.id, location.name])),
)
const locationOptions = computed(() =>
  activeLocations.value.map((location) => ({
    value: location.id,
    label: `${location.name} (${location.code})`,
  })),
)
const positionOptions = computed(() =>
  positions.value.map((row) => ({
    value: row.stock_position_id,
    label: `${locationNames.value.get(row.location_id) ?? `Emplacement …${row.location_id.slice(-6)}`} — physique ${quantityLabel(row.on_hand)}, disponible ${quantityLabel(row.central_available)}`,
  })),
)
const position = computed(
  () => positions.value.find((row) => row.stock_position_id === positionId.value) ?? null,
)
const lotOptions = computed(() =>
  (position.value?.lots ?? []).map((entry) => ({
    value: entry.lot_id,
    label: `Lot ${entry.batch_number}${entry.expires_on ? `, expire le ${entry.expires_on.split('-').reverse().join('/')}` : ''} — ${quantityLabel(entry.on_hand)} en stock${entry.status === 'QUARANTINE' ? ', en quarantaine' : ''}`,
  })),
)
const lot = computed(
  () => position.value?.lots.find((entry) => entry.lot_id === lotId.value) ?? null,
)
const lotRequired = computed(() => (position.value?.lots.length ?? 0) > 0)
const currentOnHand = computed(() => {
  if (lot.value !== null) return lot.value.on_hand
  return position.value?.on_hand ?? '0.000'
})
const currentReserved = computed(() => {
  if (lot.value !== null) return lot.value.reserved
  return position.value?.reserved ?? '0.000'
})
const available = computed(() => {
  if (lot.value !== null) {
    return centralAvailable(
      Quantity.of(lot.value.on_hand),
      Quantity.of(lot.value.reserved),
      Quantity.of(lot.value.offline_allocated),
    ).canonical()
  }
  return position.value?.central_available ?? '0.000'
})

const directionOptions = [
  { value: 'in', label: 'Entrée (+)' },
  { value: 'out', label: 'Sortie (−)' },
]

const kind = computed<MovementKind>(() => (mode.value === 'breakage' ? 'BREAKAGE' : 'ADJUSTMENT'))

const liveTargetPreview = computed(() => {
  if (item.value === null || mode.value !== 'target') return null
  const parsed = parseTargetStockQuantity(targetQuantity.value, item.value.quantity_integer_only)
  if (!parsed.ok) return null
  if (position.value === null) {
    return parsed.value.isZero()
      ? 'Aucune modification (stock à 0).'
      : `Stock initial : ${quantityLabel(parsed.value.canonical())}.`
  }
  const delta = signedDeltaOf(currentOnHand.value, parsed.value)
  if (delta.isZero()) return `Aucune modification (reste à ${quantityLabel(currentOnHand.value)}).`
  return `Écart appliqué : ${formatSignedDelta(delta)} (de ${quantityLabel(currentOnHand.value)} à ${quantityLabel(parsed.value.canonical())}).`
})

const relativeChecked = computed(() =>
  validateMovement(
    {
      kind: kind.value,
      quantity: quantity.value,
      direction: mode.value === 'breakage' ? 'out' : direction.value,
      reason: reason.value,
    },
    {
      available: available.value,
      integerOnly: item.value?.quantity_integer_only ?? true,
      lotRequired: lotRequired.value,
      lotChosen: lotId.value !== null,
    },
  ),
)

const subject = computed(() => {
  if (itemId.value === null || positionId.value === null) return null
  if (mode.value === 'target') {
    if (item.value === null) return null
    const plan = planDirectStockUpdate({
      item: item.value,
      position: position.value,
      lotId: lotId.value,
      targetText: targetQuantity.value,
      reason: reason.value,
    })
    if (!plan.ok || plan.action !== 'adjustment') return null
    return stockMovementSubject(
      positionId.value,
      itemId.value,
      plan.lotId,
      'ADJUSTMENT',
      plan.signedQuantity,
    )
  }
  const result = relativeChecked.value
  if (!result.ok) return null
  return stockMovementSubject(
    positionId.value,
    itemId.value,
    lotId.value,
    kind.value,
    result.signedQuantity,
  )
})

async function loadPositions(
  next: string | null,
  keep: { position: string | null; lot: string | null } | null = null,
): Promise<void> {
  positionId.value = null
  lotId.value = null
  positions.value = []
  if (next === null) {
    positionsState.value = 'idle'
    targetQuantity.value = ''
    return
  }
  positionsState.value = 'loading'
  try {
    const result = await getStockAvailability({ itemId: next })
    positions.value = result.data.data
    positionsState.value = 'ready'
    const kept = keep?.position ?? null
    if (kept !== null && positions.value.some((row) => row.stock_position_id === kept)) {
      positionId.value = kept
      lotId.value = keep?.lot ?? null
    } else if (positions.value.length === 1) {
      positionId.value = positions.value[0]?.stock_position_id ?? null
      const lots = positions.value[0]?.lots ?? []
      if (lots.length === 1) lotId.value = lots[0]?.lot_id ?? null
    }
    targetQuantity.value = editableQuantity(currentOnHand.value)
  } catch {
    positionsState.value = 'failed'
  }
}

watch(
  activeLocations,
  (list) => {
    if (locationId.value === null && list.length > 0) locationId.value = list[0]?.id ?? null
  },
  { immediate: true },
)

watch(
  itemId,
  (next) => {
    errors.value = {}
    infoNote.value = null
    upgradedItem.value = null
    void loadPositions(next)
  },
  { immediate: true },
)

watch(lotId, () => {
  if (mode.value === 'target') {
    targetQuantity.value = editableQuantity(currentOnHand.value)
  }
})

function setPosition(value: string | null): void {
  positionId.value = value
  const lots = position.value?.lots ?? []
  lotId.value = lots.length === 1 ? (lots[0]?.lot_id ?? null) : null
  targetQuantity.value = editableQuantity(currentOnHand.value)
}

function setMode(next: SimpleMode): void {
  mode.value = next
  errors.value = {}
  infoNote.value = null
  reason.value = next === 'breakage' ? QUICK_BREAKAGE_REASONS[0] : QUICK_ADJUSTMENT_REASONS[0]
  if (next === 'target') targetQuantity.value = editableQuantity(currentOnHand.value)
}

function setDirection(value: string | null): void {
  direction.value = value === 'out' ? 'out' : 'in'
}

function stepTarget(delta: number): void {
  const current = Number(targetQuantity.value.replace(',', '.'))
  const base = Number.isFinite(current) ? current : Number(currentOnHand.value)
  const next = Math.max(0, Math.round((base + delta) * 1000) / 1000)
  targetQuantity.value = String(next)
  if (errors.value.quantity !== undefined) errors.value = { ...errors.value, quantity: undefined }
}

async function ensureStockTracked(current: CatalogItem): Promise<CatalogItem | null> {
  if (current.stock_mode === 'STOCKED') return current
  if (upgradedItem.value?.id === current.id) return upgradedItem.value
  if (!canManageCatalog.value) {
    errors.value = {
      quantity:
        'Ce produit n’est pas encore suivi en stock : demandez à la gérante d’activer son suivi.',
    }
    return null
  }
  const payload = buildEnableStockTrackingPayload(current, withCost.value)
  if (payload === null) {
    errors.value = { quantity: 'Ce type d’article ne peut pas être suivi en stock.' }
    return null
  }
  const outcome = await command.send({
    name: 'UpdateCatalogItem',
    route: {
      method: 'PATCH',
      path: `/catalog/items/${encodeURIComponent(current.id)}`,
      expectedVersion: 'entity',
    },
    payload,
    expectedVersion: current.version,
  })
  if (outcome.kind !== 'synced') {
    after(outcome)
    return null
  }
  const updated = (outcome.result as CatalogItemResponse).data
  upgradedItem.value = updated
  mutation.reset()
  return updated
}

async function submit(): Promise<void> {
  if (saving.value) return
  success.value = null
  infoNote.value = null
  errors.value = {}

  if (itemId.value === null || item.value === null) return

  if (mode.value === 'target') {
    const plan = planDirectStockUpdate({
      item: item.value,
      position: position.value,
      lotId: lotId.value,
      targetText: targetQuantity.value,
      reason: reason.value,
      batchNumber: batchNumber.value,
      expiresOn: expiresOn.value,
    })
    if (!plan.ok) {
      errors.value = plan.errors
      return
    }
    if (plan.action === 'noop') {
      infoNote.value = `Le stock de ${item.value.name} est déjà à ${quantityLabel(currentOnHand.value)}.`
      return
    }
    if (plan.action === 'opening') {
      if (locationId.value === null) return
      const tracked = await ensureStockTracked(item.value)
      if (tracked === null) return
      pendingSuccessMessage = `Stock de ${tracked.name} défini à ${quantityLabel(plan.quantity)}.`
      occurredAt ??= currentInstant()
      const outcome = await command.send({
        name: 'RegisterOpeningStock',
        route: { method: 'POST', path: '/stock/opening', expectedVersion: 'omitted' },
        payload: buildOpeningStockPayload({
          countedAt: occurredAt,
          reason: plan.reason,
          lines: [
            {
              movementId: newUlid(),
              lotId: newUlid(),
              itemId: tracked.id,
              locationId: locationId.value,
              quantity: plan.quantity,
              batchNumber: plan.lot?.batchNumber ?? '',
              expiresOn: plan.lot?.expiresOn ?? null,
              unitCost: tracked.purchase_cost ?? null,
            },
          ],
        }),
      })
      after(outcome)
      return
    }
    if (requestOnly.value) {
      asking.value = true
      return
    }
    pendingSuccessMessage = `Stock de ${item.value.name} mis à jour (${formatSignedDelta(plan.signedQuantity)}).`
    occurredAt ??= currentInstant()
    const outcome = await command.send({
      name: 'RegisterStockMovement',
      payload: buildMovementPayload({
        movementId: mutation.effectId('movement_id'),
        itemId: item.value.id,
        positionId: plan.positionId,
        lotId: plan.lotId,
        kind: 'ADJUSTMENT',
        signedQuantity: plan.signedQuantity,
        approvalId: command.approvalId.value,
        reason: plan.reason,
        occurredAt,
      }),
      expectedVersion: null,
    })
    after(outcome)
    return
  }

  const result = relativeChecked.value
  if (!result.ok || positionId.value === null) {
    errors.value = result.ok ? {} : result.errors
    return
  }
  if (requestOnly.value) {
    asking.value = true
    return
  }
  pendingSuccessMessage = ''
  occurredAt ??= currentInstant()
  const outcome = await command.send({
    name: 'RegisterStockMovement',
    payload: buildMovementPayload({
      movementId: mutation.effectId('movement_id'),
      itemId: itemId.value,
      positionId: positionId.value,
      lotId: lotId.value,
      kind: kind.value,
      signedQuantity: result.signedQuantity,
      approvalId: command.approvalId.value,
      reason: result.reason,
      occurredAt,
    }),
    expectedVersion: null,
  })
  after(outcome)
}

function after(outcome: Awaited<ReturnType<typeof command.send>>): void {
  if (outcome.kind === 'synced') {
    if (pendingSuccessMessage !== '') {
      success.value = pendingSuccessMessage
    } else {
      const movement = (outcome.result as StockMovementResponse).data
      success.value = `${movement.kind === 'BREAKAGE' ? 'Casse' : 'Ajustement'} de ${quantityLabel(movement.signed_quantity)} enregistré sur le serveur.`
    }
    pendingSuccessMessage = ''
    quantity.value = ''
    occurredAt = null
    mutation.reset()
    command.approvalId.value = newUlid()
    command.requestedApproval.value = null
    command.notice.value = null
    upgradedItem.value = null
    void catalog.reload()
    void loadPositions(itemId.value, { position: positionId.value, lot: lotId.value })
    return
  }
  const fields = command.fields.value
  const next: typeof errors.value = {}
  if (fields['signed_quantity'] !== undefined) next.quantity = fields['signed_quantity']
  if (fields['lot_id'] !== undefined) next.lot = fields['lot_id']
  if (fields['reason'] !== undefined) next.reason = fields['reason']
  errors.value = next
}

function onRequested(approval: Approval): void {
  asking.value = false
  command.approvalRequested(approval)
}

async function passwordConfirmed(): Promise<void> {
  after(await command.passwordConfirmed())
}
</script>

<template>
  <section aria-labelledby="titre-mouvement" class="max-w-3xl space-y-6">
    <PageHeader
      title-id="titre-mouvement"
      eyebrow="Stock et achats"
      title="Mettre à jour le stock ou déclarer une casse"
      subtitle="Définissez directement la nouvelle quantité en stock, ajoutez/retirez des unités ou déclarez une casse."
      icon="edit"
      :back="{ to: { name: 'stock' }, label: 'Retour au stock' }"
    />

    <StateMessage v-if="!allowed" state="forbidden" title="Réservé à la gérante">
      Ce compte ne peut pas enregistrer de casse ni d’ajustement.
    </StateMessage>

    <form v-else class="card space-y-4 p-4 sm:p-5" novalidate @submit.prevent="submit">
      <StateMessage v-if="success" state="success" :title="success" />
      <StateMessage v-if="infoNote" state="empty" :title="infoNote" />

      <!-- 3 modes visuels simples -->
      <div class="flex flex-wrap gap-2" role="group" aria-label="Opération sur le stock">
        <button
          type="button"
          :aria-pressed="mode === 'target'"
          :class="[
            'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors',
            mode === 'target'
              ? 'border-primary bg-primary text-primary-contrast'
              : 'border-line bg-canvas text-ink hover:bg-surface',
          ]"
          @click="setMode('target')"
        >
          Définir la nouvelle quantité
        </button>
        <button
          type="button"
          :aria-pressed="mode === 'relative'"
          :class="[
            'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors',
            mode === 'relative'
              ? 'border-primary bg-primary text-primary-contrast'
              : 'border-line bg-canvas text-ink hover:bg-surface',
          ]"
          @click="setMode('relative')"
        >
          Ajouter ou retirer (+ / −)
        </button>
        <button
          type="button"
          :aria-pressed="mode === 'breakage'"
          :class="[
            'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors',
            mode === 'breakage'
              ? 'border-danger bg-danger text-white'
              : 'border-line bg-canvas text-ink hover:bg-surface',
          ]"
          @click="setMode('breakage')"
        >
          Casse ou perte
        </button>
      </div>

      <TextField
        v-if="manageableItems.length > 5"
        v-model="itemQuery"
        label="Rechercher un produit"
        type="search"
        control-id="mouvement-filtre-article"
        placeholder="Nom ou référence…"
      />
      <SelectField
        v-model="itemId"
        label="Produit"
        :options="itemOptions"
        placeholder="Choisir le produit"
        control-id="mouvement-article"
        :disabled="saving || catalog.state.value === 'loading'"
        required
      />

      <StateMessage v-if="positionsState === 'failed'" state="error" title="Stock non lu">
        Le stock de cet article n’a pas pu être lu : vérifiez la connexion puis choisissez de
        nouveau l’article.
      </StateMessage>

      <div
        v-if="item !== null && positionsState === 'ready'"
        class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-canvas px-3.5 py-2.5 text-sm"
      >
        <span class="font-medium text-ink">
          Stock actuel : <strong class="tabular-nums">{{ quantityLabel(currentOnHand) }}</strong>
        </span>
        <span v-if="currentReserved !== '0.000'" class="text-muted">
          dont <strong class="tabular-nums">{{ quantityLabel(currentReserved) }}</strong> réservé(s)
          · disponible : <strong class="tabular-nums">{{ quantityLabel(available) }}</strong>
        </span>
        <span v-else-if="item.stock_mode !== 'STOCKED'" class="text-muted">
          (non encore suivi en stock — enregistrer une quantité activera automatiquement le suivi)
        </span>
        <span v-else-if="positions.length === 0" class="text-muted">
          (aucun stock enregistré pour le moment)
        </span>
      </div>

      <SelectField
        v-if="positions.length > 1"
        :model-value="positionId"
        label="Emplacement"
        :options="positionOptions"
        placeholder="Choisir l’emplacement"
        control-id="mouvement-emplacement"
        :disabled="saving"
        required
        @update:model-value="setPosition"
      />
      <SelectField
        v-else-if="positions.length === 0 && activeLocations.length > 1"
        v-model="locationId"
        label="Emplacement"
        :options="locationOptions"
        control-id="mouvement-emplacement-init"
        :disabled="saving"
        required
      />

      <SelectField
        v-if="lotRequired"
        v-model="lotId"
        label="Lot"
        :options="lotOptions"
        placeholder="Choisir le lot"
        control-id="mouvement-lot"
        :error="errors.lot ?? null"
        :disabled="saving"
        required
      />

      <!-- Mode 1 : nouvelle quantité directe -->
      <template v-if="mode === 'target'">
        <div class="space-y-2">
          <div class="flex items-end gap-2">
            <AppButton
              variant="secondary"
              :disabled="saving || itemId === null"
              accessible-name="Diminuer la quantité de 1"
              @click="stepTarget(-1)"
              >−</AppButton
            >
            <div class="grow">
              <TextField
                v-model="targetQuantity"
                label="Nouvelle quantité en stock"
                control-id="mouvement-quantite"
                inputmode="decimal"
                :error="errors.quantity ?? null"
                :disabled="saving || itemId === null"
                required
              />
            </div>
            <AppButton
              variant="secondary"
              :disabled="saving || itemId === null"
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
          v-if="positions.length === 0 && item?.requires_expiry"
          class="grid gap-3 rounded-lg border border-line bg-canvas p-3 sm:grid-cols-2"
        >
          <TextField
            v-model="batchNumber"
            label="Numéro de lot"
            :maxlength="BATCH_NUMBER_MAX"
            control-id="mouvement-lot-init"
            :error="errors.batchNumber ?? null"
            :disabled="saving"
            required
          />
          <DateField
            v-model="expiresOn"
            label="Date d’expiration"
            control-id="mouvement-expiration-init"
            :error="errors.expiresOn ?? null"
            :disabled="saving"
            required
          />
        </div>
      </template>

      <!-- Mode 2 & 3 : relatif ou casse -->
      <template v-else>
        <StateMessage
          v-if="positionsState === 'ready' && positions.length === 0"
          state="empty"
          title="Aucun stock pour cet article"
        >
          Passez sur « Définir la nouvelle quantité » pour enregistrer le stock de cet article.
        </StateMessage>

        <SelectField
          v-if="mode === 'relative'"
          :model-value="direction"
          label="Sens"
          :options="directionOptions"
          control-id="mouvement-sens"
          :disabled="saving"
          required
          @update:model-value="setDirection"
        />

        <TextField
          v-model="quantity"
          :label="mode === 'breakage' ? 'Quantité cassée ou perdue' : 'Quantité'"
          control-id="mouvement-quantite"
          inputmode="decimal"
          :hint="
            mode === 'breakage' || direction === 'out'
              ? `Au plus ${quantityLabel(available)} disponible à retirer.`
              : 'Quantité à ajouter au stock.'
          "
          :error="errors.quantity ?? null"
          :disabled="saving || positionId === null"
          required
        />
      </template>

      <!-- Motif pré-rempli + puces rapides -->
      <div class="space-y-2">
        <TextField
          v-model="reason"
          control-id="mouvement-motif"
          label="Motif"
          :maxlength="REASON_MAX_LENGTH"
          :error="errors.reason ?? null"
          :disabled="saving"
          required
        />
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in mode === 'breakage'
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

      <StateMessage
        v-if="message"
        :state="approvalNeeded ? 'conflict' : 'error'"
        title="Mouvement non enregistré"
      >
        {{ message }}
        <template v-if="approvalNeeded && canRequest && subject" #action>
          <AppButton variant="secondary" @click="asking = true">Demander l’autorisation</AppButton>
        </template>
      </StateMessage>
      <StateMessage v-if="notice" state="empty" title="Autorisation demandée">{{
        notice
      }}</StateMessage>

      <AppButton
        type="submit"
        :variant="mode === 'breakage' ? 'danger' : 'primary'"
        :pending="saving"
        pending-label="Enregistrement…"
        :disabled="itemId === null || (mode !== 'target' && positionId === null)"
        >{{
          requestOnly
            ? 'Demander l’autorisation'
            : mode === 'breakage'
              ? 'Enregistrer la casse'
              : 'Enregistrer le stock'
        }}</AppButton
      >

      <ApprovalRequestDialog
        :open="asking"
        :subject="subject"
        :summary="`${MOVEMENT_LABELS[kind]} : ${mode === 'target' ? targetQuantity : quantity} de ${item?.name ?? 'l’article'}.`"
        @requested="onRequested"
        @cancel="asking = false"
      />
      <PasswordConfirmDialog
        :open="command.askingPassword.value"
        action="Une casse ou un ajustement de stock"
        @confirmed="passwordConfirmed"
        @cancel="command.askingPassword.value = false"
      />
    </form>
  </section>
</template>
