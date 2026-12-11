<script setup lang="ts">
/**
 * Inventaire dynamique (L1D02, EE026, EE030, AT30), module « stock », EN LIGNE, droit `stock.inventory`.
 *  - Mode par défaut à l'ouverture : « Produit par produit » — ruban cliquable de tous les produits,
 *    carte focalisée avec boutons − / +, raccourci « Conforme », puces de motif rapide en cas d'écart,
 *    navigation Précédent / Suivant (et touche Entrée), puis panneau de clôture en 1 clic dès que tout
 *    est compté ;
 *  - Mode « Liste complète » commutable à tout moment pour consulter ou saisir toutes les lignes d'un coup ;
 *  - Toutes les garanties métier restent intactes : mouvements signés append-only, réserves protégées,
 *    réauthentification (423) sans perte de saisie.
 */
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'

import { clinicToday, formatInstantFr } from '@/app/clinicTime'
import type { MutationOutcome } from '@/app/services/mutations'
import { getInventoryCount } from '@/app/services/purchasing'
import { canOnScreen, revalidateSession } from '@/app/session'
import { useUnsavedChangesGuard } from '@/app/unsavedChanges'
import ConfirmDialog from '@/components/feedback/ConfirmDialog.vue'
import ErrorSummary, { type FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TextField from '@/components/form/TextField.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import PasswordConfirmDialog from '@/components/session/PasswordConfirmDialog.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import type { InventoryCount, InventoryCountResponse } from '@/domain/contracts/generated'
import {
  checkCountChanges,
  COUNT_REASON_MAX,
  type CountLineForm,
  countFormOf,
  INVENTORY_STATUS_LABELS,
  mapInventoryServerErrors,
  parseCounted,
  varianceOf,
} from '@/domain/inventory/counting'
import { QUICK_INVENTORY_VARIANCE_REASONS } from '@/domain/inventory/quickStock'
import { formatMoney } from '@/domain/values/money'
import CommandFailure from '@/pages/purchasing/CommandFailure.vue'
import { useCatalogItems } from '@/pages/purchasing/useCatalogItems'
import { takeSalesFlash } from '@/pages/sales/flash'
import { quantityLabel } from '@/pages/sales/format'
import SalesReadMessage from '@/pages/sales/SalesReadMessage.vue'
import { useStockCommand } from '@/pages/stock/useStockCommand'
import { useServerRead } from '@/pages/today/useServerRead'

const route = useRoute()
const id = computed(() => String(route.params['id']))
const notice = ref<string | null>(takeSalesFlash())

const read = useServerRead<InventoryCount>(() => getInventoryCount(id.value))
const catalog = useCatalogItems()
const command = useStockCommand('')
const { mutation } = command
const saving = computed(() => mutation.state.value === 'saving')

const detail = shallowRef<InventoryCount | null>(null)
const forms = ref<Record<string, CountLineForm>>({})
const snapshot = ref('')
const lineErrors = ref<Record<string, string>>({})
const general = ref<string | null>(null)
const validationReason = ref('')
const quickCloseReason = ref(
  `Inventaire physique du ${clinicToday().toString().split('-').reverse().join('/')}`,
)
const abandonReason = ref('')
const askingAbandon = ref(false)
const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)

// Mode d'affichage de l'inventaire ouvert : « Produit par produit » (dynamique) ou « Liste complète ».
const viewMode = ref<'step' | 'list'>('step')
const activeIndex = ref(0)

const status = computed(() => detail.value?.status ?? null)
const lines = computed(() => detail.value?.lines ?? [])
const canValidate = computed(() => canOnScreen('stock.adjust'))
const counting = computed(() => status.value === 'OPEN')
const dirty = computed(() => counting.value && JSON.stringify(forms.value) !== snapshot.value)
useUnsavedChangesGuard(dirty)

const INVENTORY_STATUS_TONES: Readonly<Record<string, ChipTone>> = {
  OPEN: 'info',
  COUNTED: 'gold',
  VALIDATED: 'success',
  ABANDONED: 'neutral',
}
const lineFilter = ref<'ALL' | 'UNCOUNTED' | 'VARIANCE'>('ALL')
const lineQuery = ref('')

const activeLine = computed(() => lines.value[activeIndex.value] ?? lines.value[0] ?? null)

function theoreticalInputValue(raw: string): string {
  if (!raw.includes('.')) return raw
  const stripped = raw.replace(/0+$/u, '').replace(/\.$/u, '')
  return stripped === '' || stripped === '-' ? '0' : stripped
}

function lineHasVariance(line: InventoryCount['lines'][number]): boolean {
  if (counting.value) {
    const variance = liveVariance(line.line_id, line.theoretical_quantity, line.item_id)
    return variance !== null && !isZero(variance)
  }
  return line.variance_quantity !== null && !isZero(line.variance_quantity)
}

function lineIsCounted(line: InventoryCount['lines'][number]): boolean {
  if (counting.value) {
    return (forms.value[line.line_id]?.counted ?? '').trim() !== ''
  }
  return line.counted_quantity !== null
}

function lineMissingVarianceReason(line: InventoryCount['lines'][number]): boolean {
  if (!lineHasVariance(line)) return false
  const text = counting.value
    ? (forms.value[line.line_id]?.reason ?? '').trim()
    : (line.variance_reason ?? '').trim()
  return text.length < 3
}

const liveCountedLines = computed(() => lines.value.filter(lineIsCounted).length)
const liveUncountedLines = computed(() => lines.value.length - liveCountedLines.value)
const liveVarianceLines = computed(() => lines.value.filter(lineHasVariance).length)
const varianceLinesWithoutReason = computed(() => lines.value.filter(lineMissingVarianceReason))
const allLinesCounted = computed(() => lines.value.length > 0 && liveUncountedLines.value === 0)
const progressPercent = computed(() => {
  const total = detail.value?.line_count ?? lines.value.length
  if (total <= 0) return 0
  return Math.min(100, Math.round((liveCountedLines.value / total) * 100))
})

const filteredLines = computed(() => {
  const needle = lineQuery.value.trim().toLowerCase()
  return lines.value.filter((line) => {
    if (lineFilter.value === 'UNCOUNTED' && lineIsCounted(line)) return false
    if (lineFilter.value === 'VARIANCE' && !lineHasVariance(line)) return false
    if (needle === '') return true
    const haystack =
      `${line.item_name} ${line.item_reference} ${line.lot?.batch_number ?? ''}`.toLowerCase()
    return haystack.includes(needle)
  })
})

const hasLineFilter = computed(() => lineFilter.value !== 'ALL' || lineQuery.value.trim() !== '')

function resetLineFilters(): void {
  lineFilter.value = 'ALL'
  lineQuery.value = ''
}

function load(next: InventoryCount): void {
  const firstLoad = detail.value === null
  detail.value = next
  forms.value = Object.fromEntries(next.lines.map((line) => [line.line_id, countFormOf(line)]))
  snapshot.value = JSON.stringify(forms.value)
  lineErrors.value = {}
  general.value = null
  if (firstLoad && next.lines.length > 0) {
    // Place automatiquement le curseur sur le premier produit restant à compter.
    const nextUncounted = next.lines.findIndex((line) => line.counted_quantity === null)
    activeIndex.value = nextUncounted >= 0 ? nextUncounted : 0
  } else if (activeIndex.value >= next.lines.length) {
    activeIndex.value = Math.max(0, next.lines.length - 1)
  }
}

watch(
  () => read.data.value,
  (data) => {
    if (data !== null && data.id === id.value) load(data)
  },
  { immediate: true },
)

function integerOnly(itemId: string): boolean {
  return catalog.items.value.get(itemId)?.quantity_integer_only ?? true
}

/** Écart brut saisi (comptage moins théorique figé), ou null tant que la ligne n'est pas comptée ou que la saisie est refusée. */
function liveVariance(lineId: string, theoretical: string, itemId: string): string | null {
  const form = forms.value[lineId]
  if (form === undefined) return null
  const parsed = parseCounted(form.counted, integerOnly(itemId))
  return parsed.ok && parsed.value !== null ? varianceOf(theoretical, parsed.value) : null
}

function signed(value: string): string {
  return value.startsWith('-') ? quantityLabel(value) : `+${quantityLabel(value)}`
}

function isZero(value: string): boolean {
  return /^-?0(\.0+)?$/u.test(value)
}

function setCounted(lineId: string, text: string): void {
  const form = forms.value[lineId]
  if (form === undefined) return
  forms.value = { ...forms.value, [lineId]: { ...form, counted: text } }
  if (lineErrors.value[lineId] !== undefined) {
    const rest = { ...lineErrors.value }
    delete rest[lineId]
    lineErrors.value = rest
  }
}

function stepCounted(line: InventoryCount['lines'][number], delta: number): void {
  const raw = (forms.value[line.line_id]?.counted ?? '').trim().replace(',', '.')
  const current =
    raw === '' ? Number(theoreticalInputValue(line.theoretical_quantity)) : Number(raw)
  const base = Number.isFinite(current) ? current : 0
  const next = Math.max(0, Math.round((base + delta) * 1000) / 1000)
  setCounted(line.line_id, String(next))
}

function setReason(lineId: string, text: string): void {
  const form = forms.value[lineId]
  if (form === undefined) return
  forms.value = { ...forms.value, [lineId]: { ...form, reason: text } }
}

function fillDefaultVarianceReasons(): void {
  const next = { ...forms.value }
  for (const line of varianceLinesWithoutReason.value) {
    const current = next[line.line_id]
    if (current !== undefined) {
      next[line.line_id] = { ...current, reason: QUICK_INVENTORY_VARIANCE_REASONS[0] }
    }
  }
  forms.value = next
}

async function focusActiveInput(): Promise<void> {
  await nextTick()
  const current = activeLine.value
  if (current === null) return
  const input = document.getElementById(`inventaire-${current.line_id}-comptage`)
  if (input instanceof HTMLInputElement) input.focus()
}

function goToIndex(index: number): void {
  if (lines.value.length === 0) return
  activeIndex.value = Math.max(0, Math.min(lines.value.length - 1, index))
  void focusActiveInput()
}

function advanceToNext(): void {
  if (lines.value.length === 0) return
  // Cherche d'abord le prochain produit non compté après l'index courant, sinon le produit suivant.
  for (let i = activeIndex.value + 1; i < lines.value.length; i += 1) {
    const candidate = lines.value[i]
    if (candidate !== undefined && !lineIsCounted(candidate)) {
      goToIndex(i)
      return
    }
  }
  if (activeIndex.value < lines.value.length - 1) {
    goToIndex(activeIndex.value + 1)
    return
  }
  const firstUncounted = lines.value.findIndex((line) => !lineIsCounted(line))
  if (firstUncounted >= 0) goToIndex(firstUncounted)
}

function markConformeAndNext(line: InventoryCount['lines'][number]): void {
  setCounted(line.line_id, theoreticalInputValue(line.theoretical_quantity))
  advanceToNext()
}

function onStepEnter(line: InventoryCount['lines'][number]): void {
  if (!lineIsCounted(line)) return
  if (lineMissingVarianceReason(line)) {
    const reasonEl = document.getElementById(`inventaire-${line.line_id}-motif`)
    if (reasonEl instanceof HTMLInputElement) {
      reasonEl.focus()
      return
    }
  }
  advanceToNext()
}

const summary = computed<FieldErrorItem[]>(() => {
  const items: FieldErrorItem[] = []
  if (general.value !== null)
    items.push({ fieldId: 'inventaire-motif-validation', message: general.value })
  for (const line of lines.value) {
    const message = lineErrors.value[line.line_id]
    if (message !== undefined) {
      items.push({
        fieldId: `inventaire-${line.line_id}-comptage`,
        message: `${line.item_reference} : ${message}`,
      })
    }
  }
  return items
})

function showServerErrors(): void {
  const mapped = mapInventoryServerErrors(command.fields.value)
  lineErrors.value = mapped.lines
  general.value =
    mapped.general ?? (Object.keys(mapped.lines).length === 0 ? command.message.value : null)
}

async function absorb(outcome: MutationOutcome, done: string | null): Promise<boolean> {
  switch (outcome.kind) {
    case 'synced':
      mutation.reset()
      load((outcome.result as InventoryCountResponse).data)
      notice.value = done
      return true
    case 'reauthentication-required':
      return false
    case 'refused':
    case 'conflict':
      showServerErrors()
      await summaryBox.value?.focus()
      return false
    case 'session-expired':
      void revalidateSession().catch(() => undefined)
      return false
    default:
      return false
  }
}

async function saveCounts(announce: boolean): Promise<boolean> {
  notice.value = null
  const checked = checkCountChanges({ lines: lines.value, forms: forms.value, integerOnly })
  lineErrors.value = checked.errors
  if (Object.keys(checked.errors).length > 0) {
    await summaryBox.value?.focus()
    return false
  }
  if (checked.request === null) return true
  return absorb(
    await command.send({
      name: 'RecordInventoryCounts',
      route: { method: 'PATCH', path: `/inventory-counts/${encodeURIComponent(id.value)}/lines` },
      payload: checked.request,
    }),
    announce ? 'Comptages enregistrés : le stock n’a pas bougé.' : null,
  )
}

async function complete(): Promise<boolean> {
  if (saving.value) return false
  if (!(await saveCounts(false))) return false
  return absorb(
    await command.send({
      name: 'CompleteInventoryCount',
      route: { method: 'POST', path: `/inventory-counts/${encodeURIComponent(id.value)}/complete` },
      payload: {},
    }),
    'Comptage terminé : l’inventaire attend la validation de la gérante.',
  )
}

/** Clôture en 1 clic pour la gérante : enregistre les comptages, termine, puis valide les écarts. */
async function closeAndValidate(): Promise<void> {
  if (saving.value) return
  general.value = null
  // Remplit automatiquement « Écart de comptage » si la gérante a laissé un motif d'écart vide pour ne pas bloquer.
  if (varianceLinesWithoutReason.value.length > 0) {
    fillDefaultVarianceReasons()
  }
  const reason = quickCloseReason.value.trim()
  if (reason.length < 3) {
    general.value = 'Le motif de l’approbation est obligatoire (3 caractères au moins).'
    await summaryBox.value?.focus()
    return
  }
  if (status.value === 'OPEN') {
    const completed = await complete()
    if (!completed) return
  }
  await absorb(
    await command.send({
      name: 'ValidateInventoryCount',
      route: { method: 'POST', path: `/inventory-counts/${encodeURIComponent(id.value)}/validate` },
      payload: { reason },
    }),
    'Inventaire validé : les écarts sont ajustés dans le stock.',
  )
}

async function reopen(): Promise<void> {
  if (saving.value) return
  await absorb(
    await command.send({
      name: 'ReopenInventoryCount',
      route: { method: 'POST', path: `/inventory-counts/${encodeURIComponent(id.value)}/reopen` },
      payload: {},
    }),
    'Inventaire rouvert : vous pouvez corriger les comptages.',
  )
}

async function abandon(): Promise<void> {
  if (saving.value) return
  const reason = abandonReason.value.trim()
  const done = await absorb(
    await command.send({
      name: 'AbandonInventoryCount',
      route: { method: 'POST', path: `/inventory-counts/${encodeURIComponent(id.value)}/abandon` },
      payload: reason === '' ? {} : { reason },
    }),
    'Inventaire abandonné : aucun stock n’a été modifié.',
  )
  if (done) askingAbandon.value = false
}

async function validate(): Promise<void> {
  if (saving.value) return
  const reason = validationReason.value.trim()
  if (reason.length < 3) {
    general.value = 'Le motif de l’approbation est obligatoire (3 caractères au moins).'
    await summaryBox.value?.focus()
    return
  }
  await absorb(
    await command.send({
      name: 'ValidateInventoryCount',
      route: { method: 'POST', path: `/inventory-counts/${encodeURIComponent(id.value)}/validate` },
      payload: { reason },
    }),
    'Inventaire validé : les écarts sont ajustés dans le stock.',
  )
}

async function onPasswordConfirmed(): Promise<void> {
  await absorb(
    await command.passwordConfirmed(),
    'Inventaire validé : les écarts sont ajustés dans le stock.',
  )
}

async function retry(): Promise<void> {
  if (saving.value) return
  await absorb(await command.retry(), null)
}
</script>

<template>
  <section aria-labelledby="titre-inventaire" class="max-w-3xl space-y-6">
    <PageHeader
      title-id="titre-inventaire"
      eyebrow="Stock et achats"
      :title="detail ? `Inventaire ${detail.reference}` : 'Inventaire'"
      icon="clipboard"
      :back="{ to: { name: 'inventories' }, label: 'Retour aux inventaires' }"
    >
      <div v-if="detail" class="pt-1">
        <StatusChip :tone="INVENTORY_STATUS_TONES[detail.status] ?? 'neutral'">
          {{ INVENTORY_STATUS_LABELS[detail.status] ?? detail.status }}
        </StatusChip>
      </div>
    </PageHeader>

    <StateMessage v-if="notice" state="success" :title="notice" />

    <SalesReadMessage
      v-if="read.state.value !== 'ready' || detail === null"
      :state="read.state.value"
      subject="l’inventaire"
      :error="read.error.value"
      not-found-title="Inventaire introuvable"
      @retry="read.reload()"
    />

    <template v-else>
      <!-- Carte d'avancement en tête -->
      <section aria-labelledby="titre-etat-inventaire" class="card space-y-3 p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 id="titre-etat-inventaire" class="text-lg font-semibold">
            {{ detail.location_name }}
          </h2>
          <span class="text-sm text-muted">
            Figé le {{ formatInstantFr(detail.snapshot_at) }}
          </span>
        </div>

        <div v-if="detail.line_count > 0" class="space-y-1.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span class="font-medium text-ink">
              Avancement : {{ liveCountedLines }} / {{ detail.line_count }} compté{{
                liveCountedLines > 1 ? 's' : ''
              }}
              <template v-if="liveVarianceLines > 0">
                · {{ liveVarianceLines }} écart{{ liveVarianceLines > 1 ? 's' : '' }}</template
              >
            </span>
            <span class="tabular-nums font-semibold text-primary">{{ progressPercent }} %</span>
          </div>
          <div
            role="progressbar"
            aria-label="Avancement du comptage d’inventaire"
            :aria-valuenow="progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            class="h-2.5 w-full overflow-hidden rounded-full bg-canvas"
          >
            <div
              :class="[
                'h-full rounded-full transition-all duration-200',
                progressPercent === 100 ? 'bg-accent' : 'bg-primary',
              ]"
              :style="{ width: `${progressPercent}%` }"
            ></div>
          </div>
        </div>

        <p v-if="detail.status === 'VALIDATED' || detail.variance_lines > 0" class="text-sm">
          {{ detail.variance_lines }} écart{{ detail.variance_lines > 1 ? 's' : '' }}
          <template v-if="detail.variance_value_known !== null">
            · valeur au coût connu :
            <strong>{{ formatMoney(detail.variance_value_known) }}</strong>
            <template v-if="(detail.unknown_cost_lines ?? 0) > 0">
              · {{ detail.unknown_cost_lines }} écart{{
                (detail.unknown_cost_lines ?? 0) > 1 ? 's' : ''
              }}
              à coût inconnu
            </template>
          </template>
        </p>

        <p v-if="detail.status === 'VALIDATED'" class="text-sm text-muted">
          Cet inventaire est définitif : les écarts ont été ajustés par des mouvements signés et
          approuvés.
        </p>

        <!-- Commutateur de mode : Produit par produit (par défaut) / Liste complète -->
        <div
          v-if="counting && lines.length > 0"
          class="flex flex-wrap items-center gap-2 border-t border-line pt-3"
          role="group"
          aria-label="Mode de comptage"
        >
          <button
            type="button"
            :aria-pressed="viewMode === 'step'"
            :class="[
              'inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors',
              viewMode === 'step'
                ? 'border-primary bg-primary text-primary-contrast'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="viewMode = 'step'"
          >
            Produit par produit
          </button>
          <button
            type="button"
            :aria-pressed="viewMode === 'list'"
            :class="[
              'inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors',
              viewMode === 'list'
                ? 'border-primary bg-primary text-primary-contrast'
                : 'border-line bg-canvas text-ink hover:bg-surface',
            ]"
            @click="viewMode = 'list'"
          >
            Liste complète ({{ lines.length }})
          </button>
        </div>
      </section>

      <ErrorSummary ref="summaryBox" :errors="summary" />
      <CommandFailure
        :state="mutation.state.value"
        :message="null"
        :failure-message="mutation.failureMessage.value"
        :saving="saving"
        @retry="retry"
      />
      <StateMessage
        v-if="mutation.state.value === 'reauthentication-required' && !command.askingPassword.value"
        state="error"
        title="Confirmation du mot de passe demandée"
      >
        Rien n’a été enregistré : confirmez votre mot de passe pour reprendre.
        <template #action>
          <AppButton variant="secondary" @click="command.askingPassword.value = true"
            >Confirmer mon mot de passe</AppButton
          >
        </template>
      </StateMessage>

      <StateMessage
        v-if="lines.length === 0"
        state="empty"
        title="Aucun produit en stock dans cet emplacement"
      >
        Il n’y a aucune position de stock active à compter dans cet emplacement.
      </StateMessage>

      <!-- ========================================================================= -->
      <!-- MODE 1 : PRODUIT PAR PRODUIT (DYNAMIQUE, SIMPLE ET INTERACTIF)            -->
      <!-- ========================================================================= -->
      <template v-else-if="counting && viewMode === 'step' && activeLine !== null">
        <!-- Ruban cliquable pour sélectionner / faire défiler n'importe quel produit -->
        <nav aria-label="Sélection des produits de l’inventaire" class="flex flex-wrap gap-2">
          <button
            v-for="(line, idx) in lines"
            :key="line.line_id"
            type="button"
            :aria-current="idx === activeIndex ? 'step' : undefined"
            :class="[
              'inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
              idx === activeIndex
                ? 'border-2 border-primary bg-primary-soft text-ink shadow-xs'
                : lineIsCounted(line)
                  ? lineHasVariance(line)
                    ? 'border-gold bg-surface text-ink hover:border-primary'
                    : 'border-accent/60 bg-surface text-ink hover:border-primary'
                  : 'border-line bg-canvas text-muted hover:border-primary hover:text-ink',
            ]"
            @click="goToIndex(idx)"
          >
            <span class="tabular-nums text-xs opacity-75">{{ idx + 1 }}.</span>
            <span class="max-w-[14rem] truncate">{{ line.item_name }}</span>
            <AppIcon
              v-if="lineIsCounted(line) && !lineHasVariance(line)"
              name="check"
              :size="14"
              class="shrink-0 text-accent"
            />
            <span v-else-if="lineHasVariance(line)" class="shrink-0 text-xs font-bold text-gold-ink"
              >!</span
            >
          </button>
        </nav>

        <!-- Carte dynamique du produit sélectionné -->
        <div
          :key="activeLine.line_id"
          class="space-y-4 rounded-xl border-2 border-primary bg-surface p-5 shadow-card"
        >
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="space-y-1">
              <p class="text-xs font-semibold tracking-wide text-primary uppercase">
                Produit {{ activeIndex + 1 }} sur {{ lines.length }}
              </p>
              <h3 class="text-xl font-semibold break-words text-ink">
                {{ activeLine.item_name }}
              </h3>
              <p class="text-sm text-muted">
                {{ activeLine.item_reference }}
                <template v-if="activeLine.lot">
                  · Lot {{ activeLine.lot.batch_number
                  }}<template v-if="activeLine.lot.expires_on">
                    (exp. {{ activeLine.lot.expires_on.split('-').reverse().join('/') }})</template
                  >
                </template>
              </p>
            </div>
            <div class="rounded-lg border border-line bg-canvas px-3.5 py-2 text-right">
              <p class="text-xs text-muted">Stock enregistré (théorique)</p>
              <p class="text-2xl font-bold tabular-nums text-ink">
                {{ quantityLabel(activeLine.theoretical_quantity) }}
              </p>
            </div>
          </div>

          <!-- Saisie de la quantité trouvée avec − / + et raccourci Conforme -->
          <div class="space-y-3">
            <div class="flex flex-wrap items-end gap-2">
              <AppButton
                variant="secondary"
                :disabled="saving"
                :accessible-name="`Diminuer la quantité de ${activeLine.item_name}`"
                @click="stepCounted(activeLine, -1)"
                >−</AppButton
              >
              <div class="min-w-[10rem] flex-1" @keydown.enter.prevent="onStepEnter(activeLine)">
                <TextField
                  :model-value="forms[activeLine.line_id]?.counted ?? ''"
                  label="Quantité trouvée en rayon"
                  inputmode="decimal"
                  placeholder="0"
                  :control-id="`inventaire-${activeLine.line_id}-comptage`"
                  :error="lineErrors[activeLine.line_id] ?? null"
                  :disabled="saving"
                  @update:model-value="setCounted(activeLine.line_id, $event)"
                />
              </div>
              <AppButton
                variant="secondary"
                :disabled="saving"
                :accessible-name="`Augmenter la quantité de ${activeLine.item_name}`"
                @click="stepCounted(activeLine, 1)"
                >+</AppButton
              >
              <AppButton
                variant="secondary"
                :disabled="saving"
                :accessible-name="`Reprendre le théorique pour ${activeLine.item_name}`"
                @click="markConformeAndNext(activeLine)"
              >
                Conforme ({{ quantityLabel(activeLine.theoretical_quantity) }})
              </AppButton>
            </div>

            <!-- Aperçu immédiat de l'écart -->
            <div
              v-if="
                liveVariance(
                  activeLine.line_id,
                  activeLine.theoretical_quantity,
                  activeLine.item_id,
                ) !== null
              "
              class="rounded-lg px-3.5 py-2 text-sm font-medium"
              :class="
                isZero(
                  liveVariance(
                    activeLine.line_id,
                    activeLine.theoretical_quantity,
                    activeLine.item_id,
                  ) ?? '0',
                )
                  ? 'bg-accent/10 text-ink'
                  : 'bg-gold/15 text-ink'
              "
            >
              <template
                v-if="
                  isZero(
                    liveVariance(
                      activeLine.line_id,
                      activeLine.theoretical_quantity,
                      activeLine.item_id,
                    ) ?? '0',
                  )
                "
              >
                Conforme — aucun écart par rapport au stock enregistré.
              </template>
              <template v-else>
                Écart :
                <strong>{{
                  signed(
                    liveVariance(
                      activeLine.line_id,
                      activeLine.theoretical_quantity,
                      activeLine.item_id,
                    ) ?? '0',
                  )
                }}</strong>
              </template>
            </div>

            <!-- Motif rapide seulement s'il y a un écart -->
            <div
              v-if="lineHasVariance(activeLine)"
              class="space-y-2"
              @keydown.enter.prevent="advanceToNext"
            >
              <TextField
                :model-value="forms[activeLine.line_id]?.reason ?? ''"
                label="Motif de l’écart"
                placeholder="Ex. : Écart de comptage, casse…"
                :maxlength="COUNT_REASON_MAX"
                :control-id="`inventaire-${activeLine.line_id}-motif`"
                :disabled="saving"
                @update:model-value="setReason(activeLine.line_id, $event)"
              />
              <div class="flex flex-wrap gap-1.5">
                <button
                  v-for="preset in QUICK_INVENTORY_VARIANCE_REASONS"
                  :key="preset"
                  type="button"
                  :class="[
                    'inline-flex min-h-9 items-center rounded-full border px-3 text-xs font-medium transition-colors',
                    (forms[activeLine.line_id]?.reason ?? '') === preset
                      ? 'border-primary bg-primary-soft text-ink'
                      : 'border-line bg-canvas text-muted hover:text-ink',
                  ]"
                  @click="setReason(activeLine.line_id, preset)"
                >
                  {{ preset }}
                </button>
              </div>
            </div>
          </div>

          <!-- Navigation produit précédent / suivant -->
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
            <AppButton
              variant="secondary"
              :disabled="saving || activeIndex === 0"
              @click="goToIndex(activeIndex - 1)"
            >
              ← Précédent
            </AppButton>
            <div class="flex flex-wrap gap-2">
              <AppButton
                v-if="dirty"
                variant="ghost"
                :pending="saving"
                pending-label="Enregistrement…"
                @click="saveCounts(true)"
              >
                Enregistrer l’avancement
              </AppButton>
              <AppButton
                v-if="activeIndex < lines.length - 1 || liveUncountedLines > 0"
                variant="primary"
                :disabled="saving"
                @click="advanceToNext"
              >
                Produit suivant →
              </AppButton>
            </div>
          </div>
        </div>

        <!-- Panneau de clôture dynamique dès que tous les produits sont comptés -->
        <section
          v-if="allLinesCounted"
          aria-labelledby="titre-cloture-inventaire"
          class="space-y-4 rounded-xl border-2 border-accent bg-surface p-5 shadow-card"
        >
          <div>
            <h3 id="titre-cloture-inventaire" class="text-lg font-semibold text-ink">
              Tous les produits sont comptés ({{ lines.length }} / {{ lines.length }})
            </h3>
            <p class="text-sm text-muted">
              <template v-if="liveVarianceLines === 0">
                Aucun écart détecté : vous pouvez clôturer cet inventaire directement.
              </template>
              <template v-else>
                {{ liveVarianceLines }} produit{{
                  liveVarianceLines > 1 ? 's présentent' : ' présente'
                }}
                un écart qui sera ajusté automatiquement dans le stock à la clôture.
              </template>
            </p>
          </div>

          <ul
            v-if="liveVarianceLines > 0"
            class="divide-y divide-line rounded-lg border border-line bg-canvas text-sm"
          >
            <li
              v-for="line in lines.filter(lineHasVariance)"
              :key="line.line_id"
              class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <span class="font-medium text-ink">{{ line.item_name }}</span>
              <span class="tabular-nums text-muted">
                {{ quantityLabel(line.theoretical_quantity) }} →
                <strong class="text-ink">{{ forms[line.line_id]?.counted }}</strong>
                ({{
                  signed(
                    liveVariance(line.line_id, line.theoretical_quantity, line.item_id) ?? '0',
                  )
                }})
              </span>
            </li>
          </ul>

          <template v-if="canValidate">
            <TextField
              v-model="quickCloseReason"
              label="Motif de clôture"
              :maxlength="COUNT_REASON_MAX"
              control-id="inventaire-motif-cloture"
              :disabled="saving"
              required
            />
            <div class="flex flex-wrap gap-3">
              <AppButton
                variant="primary"
                :pending="saving"
                pending-label="Clôture et validation…"
                @click="closeAndValidate"
                >Clôturer et valider l’inventaire</AppButton
              >
              <AppButton variant="ghost" :disabled="saving" @click="askingAbandon = true"
                >Abandonner l’inventaire</AppButton
              >
            </div>
          </template>
          <div v-else class="flex flex-wrap gap-3">
            <AppButton :pending="saving" pending-label="Traitement…" @click="complete"
              >Terminer le comptage</AppButton
            >
            <AppButton variant="ghost" :disabled="saving" @click="askingAbandon = true"
              >Abandonner l’inventaire</AppButton
            >
          </div>
        </section>

        <!-- Actions globales en bas (sauvegarder ou abandonner en cours de comptage) -->
        <div v-else class="flex flex-wrap gap-3">
          <AppButton
            variant="secondary"
            :pending="saving"
            pending-label="Enregistrement…"
            :disabled="!dirty"
            @click="saveCounts(true)"
            >Enregistrer les comptages</AppButton
          >
          <AppButton variant="ghost" :disabled="saving" @click="askingAbandon = true"
            >Abandonner l’inventaire</AppButton
          >
        </div>
      </template>

      <!-- ========================================================================= -->
      <!-- MODE 2 : LISTE COMPLÈTE (OU LECTURE SEULE COUNTED / VALIDATED / ABANDONED) -->
      <!-- ========================================================================= -->
      <template v-else>
        <div class="card space-y-3 p-4">
          <TextField
            v-model="lineQuery"
            label="Rechercher un article ou un lot"
            type="search"
            control-id="inventaire-filtre-lignes"
            placeholder="Nom, référence ou numéro de lot…"
          />
          <div
            class="flex flex-wrap gap-2"
            role="group"
            aria-label="Filtrer les lignes d’inventaire"
          >
            <button
              type="button"
              :aria-pressed="lineFilter === 'ALL'"
              :class="[
                'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                lineFilter === 'ALL'
                  ? 'border-primary bg-primary text-primary-contrast'
                  : 'border-line bg-canvas text-ink hover:bg-surface',
              ]"
              @click="lineFilter = 'ALL'"
            >
              Toutes ({{ lines.length }})
            </button>
            <button
              type="button"
              :aria-pressed="lineFilter === 'UNCOUNTED'"
              :class="[
                'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                lineFilter === 'UNCOUNTED'
                  ? 'border-primary bg-primary text-primary-contrast'
                  : 'border-line bg-canvas text-ink hover:bg-surface',
              ]"
              @click="lineFilter = 'UNCOUNTED'"
            >
              Restant à compter ({{ liveUncountedLines }})
            </button>
            <button
              type="button"
              :aria-pressed="lineFilter === 'VARIANCE'"
              :class="[
                'inline-flex min-h-11 items-center rounded-full border px-3.5 text-sm font-medium transition-colors',
                lineFilter === 'VARIANCE'
                  ? 'border-primary bg-primary text-primary-contrast'
                  : 'border-line bg-canvas text-ink hover:bg-surface',
              ]"
              @click="lineFilter = 'VARIANCE'"
            >
              Avec écart ({{ liveVarianceLines }})
            </button>
          </div>
        </div>

        <StateMessage
          v-if="filteredLines.length === 0 && hasLineFilter"
          state="empty"
          title="Aucune ligne pour ce filtre"
        >
          Aucune ligne d’inventaire ne correspond à ce filtre.
          <template #action>
            <AppButton variant="secondary" @click="resetLineFilters"
              >Afficher toutes les lignes</AppButton
            >
          </template>
        </StateMessage>

        <ul v-else class="space-y-3">
          <li
            v-for="line in filteredLines"
            :key="line.line_id"
            class="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-card"
          >
            <div>
              <p class="font-semibold break-words">
                {{ line.item_name }} ({{ line.item_reference }})
              </p>
              <p class="text-sm text-muted break-words">
                <template v-if="line.lot">
                  Lot {{ line.lot.batch_number
                  }}<template v-if="line.lot.expires_on">
                    · expire le {{ line.lot.expires_on.split('-').reverse().join('/') }}</template
                  >
                </template>
                <template v-else>Sans lot</template>
                · théorique {{ quantityLabel(line.theoretical_quantity) }}
              </p>
            </div>

            <template v-if="counting">
              <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div class="grow">
                  <TextField
                    :model-value="forms[line.line_id]?.counted ?? ''"
                    label="Quantité trouvée"
                    inputmode="decimal"
                    hint="Zéro si rien n’est trouvé ; laisser vide = pas encore compté."
                    :control-id="`inventaire-${line.line_id}-comptage`"
                    :error="lineErrors[line.line_id] ?? null"
                    :disabled="saving"
                    @update:model-value="setCounted(line.line_id, $event)"
                  />
                </div>
                <AppButton
                  variant="secondary"
                  :disabled="saving"
                  :accessible-name="`Reprendre le théorique pour ${line.item_name}`"
                  @click="
                    setCounted(line.line_id, theoreticalInputValue(line.theoretical_quantity))
                  "
                >
                  Reprendre le théorique
                </AppButton>
              </div>
              <p
                v-if="liveVariance(line.line_id, line.theoretical_quantity, line.item_id) !== null"
                class="text-base"
                :class="
                  isZero(liveVariance(line.line_id, line.theoretical_quantity, line.item_id) ?? '0')
                    ? 'text-muted'
                    : 'font-semibold'
                "
              >
                Écart :
                {{
                  signed(liveVariance(line.line_id, line.theoretical_quantity, line.item_id) ?? '0')
                }}
              </p>
              <div
                v-if="
                  liveVariance(line.line_id, line.theoretical_quantity, line.item_id) !== null &&
                  !isZero(
                    liveVariance(line.line_id, line.theoretical_quantity, line.item_id) ?? '0',
                  )
                "
                class="space-y-2"
              >
                <TextField
                  :model-value="forms[line.line_id]?.reason ?? ''"
                  label="Motif de l’écart"
                  hint="Obligatoire pour valider : casse, vol constaté, erreur de saisie…"
                  :maxlength="COUNT_REASON_MAX"
                  :control-id="`inventaire-${line.line_id}-motif`"
                  :disabled="saving"
                  @update:model-value="setReason(line.line_id, $event)"
                />
                <div class="flex flex-wrap gap-1.5">
                  <button
                    v-for="preset in QUICK_INVENTORY_VARIANCE_REASONS"
                    :key="preset"
                    type="button"
                    class="inline-flex min-h-8 items-center rounded-full border border-line bg-canvas px-2.5 text-xs font-medium text-muted hover:text-ink"
                    @click="setReason(line.line_id, preset)"
                  >
                    {{ preset }}
                  </button>
                </div>
              </div>
            </template>
            <template v-else>
              <p class="text-base">
                <template v-if="line.counted_quantity !== null"
                  >Trouvé : {{ quantityLabel(line.counted_quantity) }}
                  <template
                    v-if="line.variance_quantity !== null && !isZero(line.variance_quantity)"
                  >
                    · écart {{ signed(line.variance_quantity) }}</template
                  ></template
                >
                <template v-else>Pas compté</template>
              </p>
              <p v-if="line.variance_reason" class="text-sm text-muted break-words">
                Motif : {{ line.variance_reason }}
              </p>
              <p
                v-else-if="
                  detail.status === 'COUNTED' &&
                  line.variance_quantity !== null &&
                  !isZero(line.variance_quantity)
                "
                class="text-sm font-semibold"
              >
                Écart sans motif : rouvrez l’inventaire pour le renseigner avant la validation.
              </p>
              <p v-if="line.adjustment_quantity !== null" class="text-base font-semibold">
                Ajusté dans le stock : {{ signed(line.adjustment_quantity) }}
                <template v-if="line.variance_value !== null">
                  · {{ formatMoney(line.variance_value) }}</template
                >
                <template
                  v-else-if="line.unit_cost === null && detail.variance_value_known !== null"
                >
                  · coût inconnu</template
                >
              </p>
            </template>
          </li>
        </ul>

        <div v-if="counting" class="flex flex-wrap gap-3">
          <AppButton
            variant="secondary"
            :pending="saving"
            pending-label="Enregistrement…"
            :disabled="!dirty"
            @click="saveCounts(true)"
            >Enregistrer les comptages</AppButton
          >
          <AppButton :pending="saving" pending-label="Traitement…" @click="complete"
            >Terminer le comptage</AppButton
          >
          <AppButton
            v-if="allLinesCounted && canValidate"
            variant="primary"
            :pending="saving"
            pending-label="Clôture et validation…"
            @click="closeAndValidate"
            >Clôturer et valider l’inventaire</AppButton
          >
          <AppButton variant="ghost" :disabled="saving" @click="askingAbandon = true"
            >Abandonner l’inventaire</AppButton
          >
        </div>
      </template>

      <section
        v-if="status === 'COUNTED'"
        aria-labelledby="titre-validation-inventaire"
        class="card space-y-4 p-4 sm:p-5"
      >
        <h2 id="titre-validation-inventaire" class="text-lg font-semibold">
          Validation par la gérante
        </h2>
        <template v-if="canValidate">
          <p class="max-w-prose text-base text-muted">
            Valider ajuste le stock : chaque écart devient un mouvement signé et approuvé. Une
            marchandise réservée pour une vente ou confiée à un poste ne se retire pas.
          </p>
          <div class="space-y-2">
            <TextAreaField
              v-model="validationReason"
              label="Motif de l’approbation"
              hint="Par exemple : inventaire de fin de mois, écarts relus avec l’équipe."
              :maxlength="COUNT_REASON_MAX"
              control-id="inventaire-motif-validation"
              :disabled="saving"
              required
            />
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="preset in [
                  quickCloseReason,
                  'Inventaire de fin de mois',
                  'Contrôle de stock',
                ]"
                :key="preset"
                type="button"
                class="inline-flex min-h-9 items-center rounded-full border border-line bg-canvas px-3 text-xs font-medium text-muted hover:text-ink"
                @click="validationReason = preset"
              >
                {{ preset }}
              </button>
            </div>
          </div>
          <p class="text-sm text-muted">
            Opération sensible : votre mot de passe peut vous être demandé avant la validation.
          </p>
          <div class="flex flex-wrap gap-3">
            <AppButton :pending="saving" pending-label="Validation en cours…" @click="validate"
              >Valider l’inventaire</AppButton
            >
            <AppButton variant="secondary" :disabled="saving" @click="reopen"
              >Rouvrir pour corriger</AppButton
            >
            <AppButton variant="ghost" :disabled="saving" @click="askingAbandon = true"
              >Abandonner l’inventaire</AppButton
            >
          </div>
        </template>
        <template v-else>
          <StateMessage state="forbidden" title="Réservé à la gérante">
            Seule la gérante valide les écarts d’un inventaire. Vous pouvez le rouvrir pour corriger
            un comptage.
          </StateMessage>
          <AppButton variant="secondary" :disabled="saving" @click="reopen"
            >Rouvrir pour corriger</AppButton
          >
        </template>
      </section>
    </template>

    <ConfirmDialog
      :open="askingAbandon"
      title="Abandonner cet inventaire ?"
      confirm-label="Abandonner l’inventaire"
      pending-label="Traitement…"
      tone="danger"
      :pending="saving"
      @confirm="abandon"
      @cancel="askingAbandon = false"
    >
      <p>Aucun stock n’est modifié. Un nouvel inventaire de cet emplacement pourra être ouvert.</p>
      <TextField v-model="abandonReason" label="Motif (facultatif)" :maxlength="COUNT_REASON_MAX" />
    </ConfirmDialog>
    <PasswordConfirmDialog
      :open="command.askingPassword.value"
      action="La validation d’un inventaire"
      @confirmed="onPasswordConfirmed"
      @cancel="command.askingPassword.value = false"
    />
  </section>
</template>
