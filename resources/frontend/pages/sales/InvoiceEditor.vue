<script setup lang="ts">
/**
 * Brouillon de facture (B02) et son émission (B03), EN LIGNE. Le patient arrive présélectionné (fiche,
 * visite de la file du jour ou choix explicite) : son identité est affichée, jamais ressaisie ; la
 * facture ne porte que son identifiant. Les lignes viennent du catalogue (recherche), ou sont libres
 * pour la gérante ; quantités exactes, remises dans la limite du droit (le serveur tranche et l'écran
 * dit l'erreur ligne par ligne). Les totaux viennent des règles partagées (`draftTotals`, mêmes
 * vecteurs que le serveur). L'enregistrement est explicite ; rien n'est dit enregistré avant la
 * réponse du serveur.
 *
 * Conflit de version (409, brouillon modifié ailleurs) : la saisie est conservée ; « Relire le
 * brouillon » montre la version actuelle et laisse choisir entre garder sa saisie (enregistrée sur la
 * version actuelle au prochain envoi) et reprendre la version actuelle.
 *
 * Émission : confirmation explicite (« La facture émise ne pourra plus être modifiée »), puis le numéro
 * définitif est affiché après la réponse du serveur seulement. Les identifiants des effets (usage du
 * numéro, document) et l'instant de la demande sont fixés pour l'intention : une reprise (coupure,
 * double clic) rejoue la même commande, jamais une seconde émission.
 *
 * Abandon (fichier 03 : « Une facture brouillon peut être abandonnée ») : un brouillon ENREGISTRÉ
 * s'abandonne après confirmation, avec un motif facultatif, par son créateur ou la gérante (le serveur
 * tranche). Rien d'autre ne change : pas de numéro, pas de stock, pas de pièce.
 *
 * Poste préparé (coffre ouvert, G1, AT37) : le brouillon, ses modifications et l'émission s'enregistrent SUR le poste
 * (« Enregistré sur ce poste », jamais « sur le serveur ») ; la facture est alors relue dans le coffre, avec le numéro de
 * la plage du poste, et l'abandon (qui demande le serveur) n'est pas offert pour un brouillon que le serveur ignore.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import { clinicTimeZone } from '@/app/clinicTime'
import { useNetworkStatus } from '@/app/network'
import { displayedLinesSha256, getInvoice, listCashSessions } from '@/app/services/billing'
import { refreshCashDrawer } from '@/app/services/cashDrawerState'
import { loadCurrentCashSessionWithFallback } from '@/app/services/localCash'
import type { MutationOutcome } from '@/app/services/mutations'
import { useMutation } from '@/app/services/useMutation'
import { canOnScreen, moduleOpenOnScreen, revalidateSession } from '@/app/session'
import { useUnsavedChangesGuard } from '@/app/unsavedChanges'
import ApprovalRequestDialog from '@/components/approvals/ApprovalRequestDialog.vue'
import CashChangeHelper from '@/components/billing/CashChangeHelper.vue'
import ConfirmDialog from '@/components/feedback/ConfirmDialog.vue'
import ErrorSummary, { type FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import SaveStatus from '@/components/feedback/SaveStatus.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import MoneyField from '@/components/form/MoneyField.vue'
import SelectField from '@/components/form/SelectField.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TextField from '@/components/form/TextField.vue'
import PatientIdentityHeader, {
  type HeaderPatient,
} from '@/components/patients/PatientIdentityHeader.vue'
import AppButton from '@/components/ui/AppButton.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import {
  buildCreateDraftPayload,
  buildUpdateDraftPayload,
  type DraftLineError,
  type DraftLineField,
  type DraftLineForm,
  draftTotals,
  freeLine,
  lineFromCatalogItem,
  linesFromInvoice,
  MAX_DRAFT_LINES,
  sameDraftLines,
  serverLineError,
  validateDraftLines,
} from '@/domain/billing/draft'
import {
  buildIssuePayload,
  heldByDevice,
  type InitialPaymentChoice,
  issueBlockers,
} from '@/domain/billing/issueInvoice'
import {
  buildPaymentPayload,
  isPaymentMethod,
  PAYMENT_METHODS,
  REFERENCE_MAX_LENGTH,
  referenceRequired,
} from '@/domain/billing/payment'
import { draftLineRightsSubject } from '@/domain/approvals/approvals'
import type {
  Approval,
  CatalogItem,
  DraftLineRightsSubject,
  Invoice,
  InvoiceResponse,
  PaymentsMethod,
} from '@/domain/contracts/generated'
import { currentInstant } from '@/domain/patients/visits'
import { formatMoney } from '@/domain/values/money'
import { newUlid } from '@/domain/values/ulid'

import CatalogPicker from './CatalogPicker.vue'
import DraftLineCard from './DraftLineCard.vue'
import { salesFailureView } from './failureView'
import { setPendingIssue, setSalesFlash, takePendingIssue } from './flash'
import { paymentMethodLabel } from './format'
import SaleStepsBar from './SaleStepsBar.vue'
import { useSalesSettings } from './useSalesSettings'

const props = withDefaults(
  defineProps<{
    /** Identité du patient affichée (fiche lue), ou null si client ponctuel ou fiche non lue. */
    patient: HeaderPatient | null
    patientId: string | null
    /** Client ponctuel (lorsque patientId === null) : nom obligatoire, téléphone facultatif. */
    walkInName?: string | null
    walkInPhone?: string | null
    visitId?: string | null
    /** Brouillon relu sur le serveur ; null : nouveau brouillon. */
    initial?: Invoice | null
    /** Brouillon lu sur la copie de ce poste (le serveur ne le connaît pas encore) : l'abandon n'est pas offert. */
    local?: boolean
  }>(),
  { walkInName: null, walkInPhone: null, visitId: null, initial: null, local: false },
)

const emit = defineEmits<{
  created: [invoice: Invoice]
  /** `onDevice` : émise sur CE poste (numéro de sa plage), le serveur ne la connaît pas encore. */
  issued: [invoice: Invoice, onDevice: boolean]
  /** Brouillon abandonné (réponse du serveur) : l'écran parent l'affiche abandonné. */
  abandoned: [invoice: Invoice]
  /** La facture n'est plus un brouillon (émise ailleurs) : l'écran parent la relit. */
  stale: []
}>()

const GENERAL_ID = 'facture-erreurs'
const CATALOG_ID = 'facture-catalogue'

const timeZone = clinicTimeZone()
const draftMutation = useMutation()
const issueMutation = useMutation()
const autoPaymentMutation = useMutation()
const abandonMutation = useMutation()
const { serverReachable } = useNetworkStatus()

const priceAuthority = computed(() => canOnScreen('catalog.manage'))
/** Plafond de remise EFFECTIF de ce compte (lu sur le serveur) : dit à côté de chaque remise. */
const salesSettings = useSalesSettings()
const discountCap = computed(() => salesSettings.value?.discount_cap_percent ?? null)
const canIssue = computed(() => canOnScreen('invoice.issue') || canOnScreen('exam_fee.collect'))
/** Mêmes droits que la modification du brouillon ; le serveur réserve l'abandon au créateur et à la gérante. */
const canAbandon = computed(() => canOnScreen('invoice.create') || canOnScreen('exam_fee.collect'))
const canReadCash = computed(() => canOnScreen('cash.own_session') || canOnScreen('cash.manage'))
const canManageCash = computed(() => canOnScreen('cash.manage'))
const showStock = computed(() => moduleOpenOnScreen('stock') && canOnScreen('stock.read'))

/** Session de caisse ouverte détectée pour prévenir avant l'émission ou encaisser sur un poste préparé. */
const openCashSessionState = ref<'unknown' | 'open' | 'missing'>('unknown')
const resolvedCashSessionId = ref<string | null>(null)

async function probeOpenCashSession(): Promise<void> {
  if (!canReadCash.value) {
    openCashSessionState.value = 'unknown'
    resolvedCashSessionId.value = null
    return
  }
  try {
    const current = await loadCurrentCashSessionWithFallback()
    if (current.session !== null) {
      resolvedCashSessionId.value = current.session.id
      openCashSessionState.value = 'open'
      return
    }
    if (current.localPending !== null) {
      resolvedCashSessionId.value = current.localPending.cashSessionId
      openCashSessionState.value = 'open'
      return
    }
    if (canManageCash.value && serverReachable.value) {
      const openList = await listCashSessions({ state: 'open' })
      const firstOpen = openList.data.data[0] ?? null
      if (firstOpen !== null) {
        resolvedCashSessionId.value = firstOpen.id
        openCashSessionState.value = 'open'
        return
      }
    }
    resolvedCashSessionId.value = null
    openCashSessionState.value = 'missing'
  } catch {
    openCashSessionState.value = 'unknown'
  }
}

onMounted(() => {
  void probeOpenCashSession()
  if (props.initial !== null && takePendingIssue('invoice', props.initial.id)) {
    void requestIssue()
  }
})
watch(
  () => [canReadCash.value, canManageCash.value, serverReachable.value],
  () => void probeOpenCashSession(),
)

const isWalkIn = computed(() => props.patientId === null)
const baseline = shallowRef<Invoice | null>(props.initial)
const editableWalkInName = ref<string>(
  props.initial?.walk_in_customer_name ?? props.walkInName ?? '',
)
const editableWalkInPhone = ref<string>(
  props.initial?.walk_in_customer_phone ?? props.walkInPhone ?? '',
)
const savedWalkInName = ref<string>(editableWalkInName.value)
const savedWalkInPhone = ref<string>(editableWalkInPhone.value)
watch(
  () => props.walkInName,
  (next) => {
    if (baseline.value === null && next !== undefined) editableWalkInName.value = next ?? ''
  },
)
watch(
  () => props.walkInPhone,
  (next) => {
    if (baseline.value === null && next !== undefined) editableWalkInPhone.value = next ?? ''
  },
)
const lines = ref<DraftLineForm[]>(props.initial === null ? [] : linesFromInvoice(props.initial))
const savedLines = shallowRef<DraftLineForm[]>(lines.value.map((line) => ({ ...line })))
const savedAt = ref<string | null>(null)
const nothingToSave = ref(false)
const itemNotice = ref<string | null>(null)
const pendingAutoIssue = ref(false)
const issueCashHelper = ref<{ reset: () => void } | null>(null)
/**
 * Prix ou remise au-delà des droits du compte (422 `APPROVAL_REQUIRED_OR_EXPIRED`) : contenu exact des lignes
 * envoyées, pour une demande d'autorisation à la gérante (B06). Une fois accordée, le brouillon s'enregistre
 * avec EXACTEMENT ces lignes : le serveur retrouve l'autorisation par son contenu et la consomme.
 */
const rightsSubject = ref<DraftLineRightsSubject | null>(null)
const askingRights = ref(false)
const rightsRequested = ref<string | null>(null)
const mayRequestRights = computed(
  () => canOnScreen('approval.request') && moduleOpenOnScreen('settings'),
)

const lineErrors = ref<Record<string, Partial<Record<DraftLineField, string>>>>({})
const generalErrors = ref<string[]>([])
const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)

/** Cartes des lignes, par identifiant de ligne (lecture des champs avant l'envoi). */
const cards = new Map<string, { commit: () => boolean }>()

function setCard(lineId: string, element: unknown): void {
  if (element === null) cards.delete(lineId)
  else cards.set(lineId, element as { commit: () => boolean })
}

onBeforeUnmount(() => cards.clear())

const totals = computed(() => draftTotals(lines.value))
const dirty = computed(
  () =>
    !sameDraftLines(lines.value, savedLines.value) ||
    (isWalkIn.value &&
      baseline.value !== null &&
      (editableWalkInName.value.trim() !== savedWalkInName.value.trim() ||
        editableWalkInPhone.value.trim() !== savedWalkInPhone.value.trim())),
)
useUnsavedChangesGuard(dirty)

const saving = computed(() => draftMutation.state.value === 'saving')
const issuing = computed(() => issueMutation.state.value === 'saving')
const abandoning = computed(() => abandonMutation.state.value === 'saving')
/** Facture émise sur le poste mais non relisible ici : l'écran ne propose plus ni modification ni nouvelle émission. */
const lockedAfterLocalIssue = ref(false)
const busy = computed(
  () => saving.value || issuing.value || abandoning.value || lockedAfterLocalIssue.value,
)

const draftFailure = computed(() =>
  draftMutation.state.value === 'conflict' ? null : salesFailureView(draftMutation.state.value),
)
const issueFailure = computed(() =>
  issueMutation.state.value === 'conflict' ? null : salesFailureView(issueMutation.state.value),
)
const abandonFailure = computed(() =>
  abandonMutation.state.value === 'conflict' ? null : salesFailureView(abandonMutation.state.value),
)

const summary = computed<FieldErrorItem[]>(() => {
  const items: FieldErrorItem[] = generalErrors.value.map((message) => ({
    fieldId: GENERAL_ID,
    message,
  }))
  lines.value.forEach((line, index) => {
    const errors = lineErrors.value[line.lineId]
    if (errors === undefined) return
    for (const [field, message] of Object.entries(errors)) {
      if (message === undefined) continue
      items.push({
        fieldId: `ligne-${line.lineId}-${field}`,
        message: `Ligne ${index + 1} : ${message}`,
      })
    }
  })
  return items
})

function clearFeedback(): void {
  lineErrors.value = {}
  generalErrors.value = []
  nothingToSave.value = false
  itemNotice.value = null
  rightsSubject.value = null
}

/** Demande d'autorisation créée : elle attend la décision de la gérante. */
function rightsRequestSent(approval: Approval): void {
  askingRights.value = false
  rightsRequested.value = `Demande d’autorisation envoyée à la gérante (${approval.reason}). Une fois accordée, enregistrez de nouveau le brouillon sans modifier ses lignes.`
}

function showLineErrors(errors: readonly DraftLineError[]): void {
  const byLine: Record<string, Partial<Record<DraftLineField, string>>> = {}
  for (const error of errors) {
    const line = lines.value[error.index]
    if (line === undefined) continue
    byLine[line.lineId] = { ...(byLine[line.lineId] ?? {}), [error.field]: error.message }
  }
  lineErrors.value = byLine
}

function dropLineErrors(lineId: string): void {
  if (lineErrors.value[lineId] === undefined) return
  const rest = { ...lineErrors.value }
  delete rest[lineId]
  lineErrors.value = rest
}

// --- Lignes ---------------------------------------------------------------------------------------

/** Incrémente d'une unité exacte une quantité canonique (« 1.000 » → « 2.000 ») sans arrondi flottant. */
function incrementCanonicalQuantity(
  quantity: string | null,
): { canonical: string; display: string } | null {
  if (quantity === null) return null
  const match = /^(\d+)(?:\.(\d+))?$/.exec(quantity.trim())
  if (match === null) return null
  const intPart = Number(match[1])
  if (!Number.isSafeInteger(intPart)) return null
  const nextInt = intPart + 1
  const frac = match[2] ?? '000'
  const isWhole = /^0*$/.test(frac)
  return {
    canonical: `${nextInt}.${frac.padEnd(3, '0').slice(0, 3)}`,
    display: isWhole ? String(nextInt) : `${nextInt},${frac}`,
  }
}

function addItem(item: CatalogItem): void {
  const existingIndex = lines.value.findIndex(
    (line) =>
      line.catalogItemId === item.id &&
      line.unitPriceGross === item.sale_price &&
      (line.discountGross ?? 0) === 0,
  )
  if (existingIndex !== -1) {
    const existing = lines.value[existingIndex]
    const incremented = existing ? incrementCanonicalQuantity(existing.quantity) : null
    if (existing !== undefined && incremented !== null) {
      updateLine(existingIndex, { ...existing, quantity: incremented.canonical })
      itemNotice.value = `Quantité de « ${item.name} » portée à ${incremented.display}.`
      return
    }
  }
  if (lines.value.length >= MAX_DRAFT_LINES) {
    generalErrors.value = [`Une facture compte au plus ${MAX_DRAFT_LINES} lignes.`]
    return
  }
  lines.value = [...lines.value, lineFromCatalogItem(item, newUlid())]
  itemNotice.value = null
  nothingToSave.value = false
}

function addFreeLine(): void {
  if (lines.value.length >= MAX_DRAFT_LINES) return
  lines.value = [...lines.value, freeLine(newUlid())]
  nothingToSave.value = false
}

function updateLine(index: number, line: DraftLineForm): void {
  const next = [...lines.value]
  next[index] = line
  lines.value = next
  dropLineErrors(line.lineId)
  nothingToSave.value = false
}

function removeLine(index: number): void {
  const removed = lines.value[index]
  lines.value = lines.value.filter((_line, position) => position !== index)
  if (removed !== undefined) dropLineErrors(removed.lineId)
  nothingToSave.value = false
}

/** Lignes relues du serveur, avec le mode de stock déjà connu de l'écran (non renvoyé par la facture). */
function withKnownStock(next: DraftLineForm[]): DraftLineForm[] {
  const known = new Map(lines.value.map((line) => [line.lineId, line]))
  return next.map((line) => {
    const previous = known.get(line.lineId)
    return previous === undefined
      ? line
      : { ...line, stockMode: previous.stockMode, catalogPrice: previous.catalogPrice }
  })
}

// --- Enregistrement du brouillon ------------------------------------------------------------------

/** Conflit de version : la version actuelle relue, à comparer avant de choisir. */
const needsReload = ref(false)
const latest = shallowRef<Invoice | null>(null)
const reloading = ref(false)
const reloadProblem = ref<string | null>(null)

function applyServerRefusal(
  fields: Readonly<Record<string, readonly string[]>>,
  message: string,
): void {
  const byLine: DraftLineError[] = []
  const general: string[] = []
  for (const [key, messages] of Object.entries(fields)) {
    const first = messages[0]
    if (first === undefined) continue
    const lineError = serverLineError(key, first)
    if (lineError === null) general.push(first)
    else byLine.push(lineError)
  }
  showLineErrors(byLine)
  generalErrors.value = general.length === 0 && byLine.length === 0 ? [message] : general
}

function afterServerInvoice(invoice: Invoice): void {
  baseline.value = invoice
  lines.value = withKnownStock(linesFromInvoice(invoice))
  savedLines.value = lines.value.map((line) => ({ ...line }))
  if (invoice.patient_id === null) {
    editableWalkInName.value = invoice.walk_in_customer_name ?? ''
    editableWalkInPhone.value = invoice.walk_in_customer_phone ?? ''
    savedWalkInName.value = editableWalkInName.value
    savedWalkInPhone.value = editableWalkInPhone.value
  }
}

/**
 * Facture que le poste vient d'enregistrer, relue dans le coffre (`getInvoice` rend la copie du poste tant que le serveur
 * ne l'a pas consolidée). Null si elle ne peut pas être reconstruite ici : la pièce reste dans le journal du poste.
 */
async function readDeviceInvoice(
  invoiceId: string,
  status: 'DRAFT' | 'ISSUED',
): Promise<Invoice | null> {
  try {
    const result = await getInvoice(invoiceId)
    // Une facture émise sur le poste que le poste ne sait pas reconstruire (patient du serveur seulement) se relit sur
    // le serveur comme son BROUILLON : ce n'est pas la facture émise, elle n'est jamais présentée comme telle.
    return result.data.id === invoiceId && result.data.status === status ? result.data : null
  } catch {
    return null
  }
}

const ISSUED_NOT_READ_ON_DEVICE =
  'La facture est émise sur ce poste mais n’a pas pu y être relue (identité du patient ou en-tête du cabinet inconnus du poste) : elle part à la synchronisation. Ne l’émettez pas de nouveau ; elle s’affichera au retour du serveur.'

const NOT_READ_ON_DEVICE =
  'La pièce est enregistrée sur ce poste mais n’a pas pu y être relue (identité du patient ou en-tête du cabinet inconnus du poste) : elle part à la synchronisation, ne la refaites pas.'

/** Lignes et facture de la dernière demande d'enregistrement : contenu exact d'une éventuelle autorisation. */
let lastSent: { invoiceId: string; lines: Parameters<typeof draftLineRightsSubject>[2] } | null =
  null

async function afterSave(result: MutationOutcome, creating: boolean): Promise<void> {
  switch (result.kind) {
    case 'synced': {
      const invoice = (result.result as InvoiceResponse).data
      savedAt.value = result.at
      afterServerInvoice(invoice)
      if (creating) {
        setSalesFlash('Brouillon de facture enregistré sur le serveur.')
        if (pendingAutoIssue.value) setPendingIssue('invoice', invoice.id)
        emit('created', invoice)
      }
      return
    }
    case 'saved-local': {
      // Enregistré sur ce poste (poste préparé) : rien n'est dit « sur le serveur », qui ne connaît pas encore le brouillon.
      savedAt.value = result.at
      const invoice =
        lastSent === null ? null : await readDeviceInvoice(lastSent.invoiceId, 'DRAFT')
      if (invoice === null) {
        generalErrors.value = [NOT_READ_ON_DEVICE]
        await summaryBox.value?.focus()
        return
      }
      afterServerInvoice(invoice)
      if (creating) {
        setSalesFlash(
          'Brouillon de facture enregistré sur ce poste, en attente de synchronisation.',
        )
        if (pendingAutoIssue.value) setPendingIssue('invoice', invoice.id)
        emit('created', invoice)
      }
      return
    }
    case 'conflict':
      needsReload.value = true
      return
    case 'refused':
      if (result.error.code === 'STATE_TRANSITION_REFUSED') {
        emit('stale')
        return
      }
      if (result.error.code === 'APPROVAL_REQUIRED_OR_EXPIRED' && lastSent !== null) {
        rightsSubject.value = draftLineRightsSubject(
          lastSent.invoiceId,
          props.patientId,
          lastSent.lines,
        )
      }
      applyServerRefusal(result.error.fields, result.error.message)
      await summaryBox.value?.focus()
      return
    case 'session-expired':
    case 'reauthentication-required':
      void revalidateSession().catch(() => undefined)
      return
    default:
      return
  }
}

function commitCards(): boolean {
  let ok = true
  for (const card of cards.values()) ok = card.commit() && ok
  return ok
}

async function save(): Promise<void> {
  if (busy.value) return
  clearFeedback()
  const committed = commitCards()
  const check = validateDraftLines(lines.value)
  const walkInErrors: string[] = []
  if (isWalkIn.value) {
    const trimmedName = editableWalkInName.value.trim()
    const trimmedPhone = editableWalkInPhone.value.trim()
    if (trimmedName.length < 2) {
      walkInErrors.push('Indiquez le nom du client ponctuel (au moins 2 caractères).')
    } else if (trimmedName.length > 180) {
      walkInErrors.push('Le nom du client ponctuel compte au plus 180 caractères.')
    }
    if (trimmedPhone.length > 32) {
      walkInErrors.push('Le téléphone du client ponctuel compte au plus 32 caractères.')
    }
  }
  if (!committed || check.errors.length > 0 || check.general !== null || walkInErrors.length > 0) {
    showLineErrors(check.errors)
    const general: string[] = [...walkInErrors]
    if (check.general !== null) general.push(check.general)
    else if (!committed && check.errors.length === 0 && walkInErrors.length === 0) {
      general.push('Certaines valeurs saisies sont refusées : corrigez-les.')
    }
    generalErrors.value = general
    await summaryBox.value?.focus()
    return
  }
  const base = baseline.value
  if (base !== null && !dirty.value) {
    nothingToSave.value = true
    return
  }
  if (base === null) {
    const payload = buildCreateDraftPayload({
      invoiceId: draftMutation.effectId('invoice_id'),
      patientId: props.patientId,
      walkInCustomerName: isWalkIn.value ? editableWalkInName.value : null,
      walkInCustomerPhone: isWalkIn.value ? editableWalkInPhone.value : null,
      visitId: isWalkIn.value ? null : props.visitId,
      dueDate: null,
      lines: lines.value,
    })
    lastSent = { invoiceId: payload.invoice_id, lines: payload.lines }
    await afterSave(await draftMutation.submit({ name: 'CreateInvoiceDraft', payload }), true)
    return
  }
  const payload = buildUpdateDraftPayload({
    invoiceId: base.id,
    visitId: base.visit_id,
    dueDate: base.due_date,
    ...(isWalkIn.value
      ? {
          walkInCustomerName: editableWalkInName.value,
          walkInCustomerPhone: editableWalkInPhone.value,
        }
      : {}),
    lines: lines.value,
  })
  lastSent = { invoiceId: base.id, lines: payload.lines }
  await afterSave(
    await draftMutation.submit({
      name: 'UpdateDraft',
      path: { id: base.id },
      payload,
      expectedVersion: base.draft_version,
    }),
    false,
  )
}

async function retrySave(): Promise<void> {
  if (busy.value) return
  await afterSave(await draftMutation.retry(), baseline.value === null)
}

async function reloadDraft(): Promise<void> {
  const base = baseline.value
  if (reloading.value || base === null) return
  reloading.value = true
  reloadProblem.value = null
  try {
    const result = await getInvoice(base.id)
    if (result.data.status !== 'DRAFT') {
      emit('stale')
      return
    }
    latest.value = result.data
  } catch {
    reloadProblem.value =
      'Le brouillon n’a pas pu être relu (serveur indisponible ou refus) : votre saisie est conservée, réessayez.'
  } finally {
    reloading.value = false
  }
}

/** Garder sa saisie : elle partira sur la version actuelle au prochain enregistrement. */
function keepMine(): void {
  const current = latest.value
  if (current === null) return
  baseline.value = current
  savedLines.value = withKnownStock(linesFromInvoice(current))
  latest.value = null
  needsReload.value = false
}

/** Reprendre la version actuelle : la saisie de cet écran est abandonnée. */
function takeLatest(): void {
  const current = latest.value
  if (current === null) return
  afterServerInvoice(current)
  clearFeedback()
  latest.value = null
  needsReload.value = false
}

// --- Émission -------------------------------------------------------------------------------------

const confirmingIssue = ref(false)
/** Instant de la demande d'émission : fixé pour l'intention (même charge à chaque reprise). */
let issueRequestedAt: string | null = null
const issueNotice = ref<string | null>(null)

const ISSUE_METHOD_OPTIONS = PAYMENT_METHODS.map((value) => ({
  value,
  label: paymentMethodLabel(value),
}))
const issuePaymentMode = ref<'full' | 'partial' | 'later'>('full')
const issueAmount = ref<number | null>(null)
const issueMethodValue = ref<string | null>('CASH')
const issueReference = ref('')
const issueAmountField = ref<{ commit: () => boolean } | null>(null)
const issuePaymentErrors = ref<{
  amount?: string
  method?: string
  reference?: string
  cashSession?: string
}>({})

const referenceMethods = computed(() => salesSettings.value?.payment_reference_required ?? null)
const issueMethod = computed<PaymentsMethod | null>(() =>
  isPaymentMethod(issueMethodValue.value) ? issueMethodValue.value : null,
)
const issueReferenceNeeded = computed(
  () =>
    (issueAmount.value ?? 0) > 0 && referenceRequired(issueMethod.value, referenceMethods.value),
)
const remainingAfterIssue = computed(() => {
  const total = totals.value.total ?? 0
  const amount = issueAmount.value ?? 0
  return Math.max(0, total - Math.max(0, amount))
})
const issueCashBlocked = computed(
  () =>
    (issueAmount.value ?? 0) > 0 &&
    issueMethod.value === 'CASH' &&
    openCashSessionState.value === 'missing',
)

function selectIssuePaymentMode(mode: 'full' | 'partial' | 'later'): void {
  const total = totals.value.total ?? 0
  issuePaymentMode.value = mode
  delete issuePaymentErrors.value.amount
  if (mode === 'full') {
    issueAmount.value = total
  } else if (mode === 'later') {
    issueAmount.value = 0
    delete issuePaymentErrors.value.cashSession
    delete issuePaymentErrors.value.reference
  } else {
    if (issueAmount.value === null || issueAmount.value === 0 || issueAmount.value === total) {
      issueAmount.value = null
    }
    requestAnimationFrame(() => {
      document.getElementById('emission-montant-encaisse')?.focus()
    })
  }
}

watch(issueAmount, (value) => {
  const total = totals.value.total ?? 0
  if (value === null) return
  if (value === 0) issuePaymentMode.value = 'later'
  else if (value === total && total > 0) issuePaymentMode.value = 'full'
  else issuePaymentMode.value = 'partial'
})

const issueRecapTone = computed(() => {
  const total = totals.value.total ?? 0
  const amount = issueAmount.value
  if (amount === null) return 'border-warning bg-warning-soft'
  if (amount === 0) return 'border-line bg-surface'
  if (amount < total) return 'border-gold bg-gold-soft/50'
  return 'border-accent/40 bg-primary-soft'
})

watch(issueMethodValue, () => {
  delete issuePaymentErrors.value.method
  delete issuePaymentErrors.value.reference
  delete issuePaymentErrors.value.cashSession
})

watch(issueReference, () => {
  delete issuePaymentErrors.value.reference
})

const held = computed(() => baseline.value !== null && heldByDevice(baseline.value))
const showCashWarning = computed(
  () =>
    !props.local &&
    !held.value &&
    serverReachable.value &&
    openCashSessionState.value === 'missing' &&
    (totals.value.total ?? 0) > 0,
)
/** Raisons connues de ne pas émettre, dites sous le bouton (le serveur revérifie tout). */
const issueHints = computed(() => {
  const base = baseline.value
  return base === null || dirty.value ? [] : issueBlockers(base, totals.value.total)
})
const issueReady = computed(
  () => baseline.value !== null && !dirty.value && issueHints.value.length === 0,
)

async function requestIssue(): Promise<void> {
  if (busy.value) return
  clearFeedback()
  issueNotice.value = null
  const base = baseline.value
  if (base === null) return
  if (dirty.value) {
    generalErrors.value = [
      'Enregistrez le brouillon avant de l’émettre : la facture émise est celle enregistrée.',
    ]
    await summaryBox.value?.focus()
    return
  }
  const blockers = issueBlockers(base, totals.value.total)
  if (blockers.length > 0) {
    generalErrors.value = blockers
    await summaryBox.value?.focus()
    return
  }
  issuePaymentMode.value = 'full'
  issueAmount.value = totals.value.total ?? 0
  issueMethodValue.value = 'CASH'
  issueReference.value = ''
  issuePaymentErrors.value = {}
  issueCashHelper.value?.reset()
  confirmingIssue.value = true
}

/** Enchaîne l'enregistrement du brouillon puis ouvre la confirmation d'émission (sans sauter la confirmation). */
async function saveAndRequestIssue(): Promise<void> {
  if (busy.value || !canIssue.value || held.value) return
  const wasNew = baseline.value === null
  pendingAutoIssue.value = true
  try {
    await save()
    if (
      !wasNew &&
      baseline.value !== null &&
      !dirty.value &&
      !needsReload.value &&
      generalErrors.value.length === 0 &&
      Object.keys(lineErrors.value).length === 0 &&
      (draftMutation.state.value === 'synced' || draftMutation.state.value === 'saved-local')
    ) {
      await requestIssue()
    }
  } finally {
    pendingAutoIssue.value = false
  }
}

function closeIssueConfirm(): void {
  confirmingIssue.value = false
  issuePaymentErrors.value = {}
  issueCashHelper.value?.reset()
}

async function afterIssue(result: MutationOutcome): Promise<void> {
  confirmingIssue.value = false
  switch (result.kind) {
    case 'synced': {
      const invoice = (result.result as InvoiceResponse).data
      savedLines.value = lines.value.map((line) => ({ ...line }))
      const confirmed = invoice.payments.filter((payment) => payment.status === 'CONFIRMED')
      const last = confirmed[confirmed.length - 1] ?? null
      const lastReceipt = last?.receipt_number ?? null
      const methodPhrase =
        last === null || last.method === 'CASH'
          ? 'en espèces'
          : `par ${paymentMethodLabel(last.method)}`
      if (invoice.number === null) {
        setSalesFlash('Facture émise.')
      } else if (confirmed.length > 0 && invoice.balance.paid_net > 0) {
        if (invoice.balance.balance_due === 0) {
          setSalesFlash(
            `Facture émise : numéro ${invoice.number}. Encaissement immédiat : ${formatMoney(invoice.balance.paid_net)} ${methodPhrase}${lastReceipt !== null ? ` (reçu ${lastReceipt})` : ''}.`,
          )
        } else {
          setSalesFlash(
            `Facture émise : numéro ${invoice.number}. Encaissé : ${formatMoney(invoice.balance.paid_net)} ${methodPhrase}${lastReceipt !== null ? ` (reçu ${lastReceipt})` : ''}. Reste à encaisser : ${formatMoney(invoice.balance.balance_due)}.`,
          )
        }
      } else if (invoice.balance.balance_due > 0) {
        setSalesFlash(
          `Facture émise : numéro ${invoice.number}. Reste à encaisser : ${formatMoney(invoice.balance.balance_due)}.`,
        )
      } else {
        setSalesFlash(`Facture émise : numéro ${invoice.number}.`)
      }
      void refreshCashDrawer({ force: true })
      emit('issued', invoice, false)
      return
    }
    case 'saved-local': {
      // Émise sur ce poste : numéro de la plage du poste, définitif ; le serveur la reçoit à la synchronisation.
      const base = baseline.value
      const invoice = base === null ? null : await readDeviceInvoice(base.id, 'ISSUED')
      if (invoice === null) {
        // Émise sur le poste mais non relisible ici : plus rien ne s'édite ni ne s'émet depuis cet écran.
        lockedAfterLocalIssue.value = true
        generalErrors.value = [ISSUED_NOT_READ_ON_DEVICE]
        await summaryBox.value?.focus()
        return
      }
      savedLines.value = lines.value.map((line) => ({ ...line }))
      const chosenAmount = Math.min(invoice.total_gross, issueAmount.value ?? invoice.total_gross)
      const chosenMethod = issueMethod.value ?? 'CASH'
      const trimmedRef = issueReference.value.trim()
      let autoCollectedOffline = false
      if (chosenAmount > 0 && (chosenMethod !== 'CASH' || resolvedCashSessionId.value !== null)) {
        const paymentResult = await autoPaymentMutation.submit({
          name: 'RegisterPayment',
          path: { id: invoice.id },
          payload: buildPaymentPayload({
            invoiceId: invoice.id,
            amount: chosenAmount,
            method: chosenMethod,
            reference: trimmedRef === '' ? null : trimmedRef,
            effectiveAt: invoice.issued_at ?? currentInstant(),
            cashSessionId: chosenMethod === 'CASH' ? resolvedCashSessionId.value : null,
            effects: {
              paymentId: autoPaymentMutation.effectId('payment_id'),
              receiptId: autoPaymentMutation.effectId('receipt_id'),
              receiptNumberUsageId: autoPaymentMutation.effectId('receipt_number_usage_id'),
              receiptDocumentId: autoPaymentMutation.effectId('receipt_document_id'),
            },
          }),
          expectedVersion: invoice.ledger_version ?? 1,
        })
        autoCollectedOffline =
          paymentResult.kind === 'saved-local' || paymentResult.kind === 'synced'
      }
      const offlineMethodPhrase =
        chosenMethod === 'CASH' ? 'en espèces' : `par ${paymentMethodLabel(chosenMethod)}`
      setSalesFlash(
        invoice.number === null
          ? 'Facture émise sur ce poste, en attente de synchronisation.'
          : autoCollectedOffline
            ? chosenAmount === invoice.total_gross
              ? `Facture émise sur ce poste : numéro ${invoice.number}, encaissée 100 % ${offlineMethodPhrase}, en attente de synchronisation.`
              : `Facture émise sur ce poste : numéro ${invoice.number}, encaissé ${formatMoney(chosenAmount)} ${offlineMethodPhrase}, reste à encaisser ${formatMoney(invoice.total_gross - chosenAmount)}, en attente de synchronisation.`
            : `Facture émise sur ce poste : numéro ${invoice.number}, en attente de synchronisation.`,
      )
      void refreshCashDrawer({ force: true })
      emit('issued', invoice, true)
      return
    }
    case 'conflict':
      needsReload.value = true
      return
    case 'refused': {
      const error = result.error
      if (error.code === 'STATE_TRANSITION_REFUSED') {
        if (error.details['current_status'] === 'CASH_SESSION_REQUIRED') {
          openCashSessionState.value = 'missing'
          resolvedCashSessionId.value = null
          applyServerRefusal(error.fields, error.message)
          await summaryBox.value?.focus()
          return
        }
        emit('stale')
        return
      }
      if ('number_usage_id' in error.fields || 'document_id' in error.fields) {
        // Les identifiants de cette émission sont déjà pris : elle a probablement abouti.
        issueNotice.value =
          'Cette émission a peut-être déjà été enregistrée : la facture est relue, ne recommencez pas.'
        emit('stale')
        return
      }
      applyServerRefusal(error.fields, error.message)
      const available = error.details['available']
      if (error.code === 'STOCK_UNAVAILABLE' && available !== undefined && available !== null) {
        generalErrors.value = [
          ...generalErrors.value,
          `Stock insuffisant : disponible ${String(available)} selon le serveur.`,
        ]
      }
      const expectedTotal = error.details['expected_total']
      if (typeof expectedTotal === 'number') {
        generalErrors.value = [
          ...generalErrors.value,
          `Le serveur calcule un total de ${formatMoney(expectedTotal)} : relisez le brouillon.`,
        ]
      }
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

async function confirmIssue(): Promise<void> {
  const base = baseline.value
  const total = totals.value.total
  if (issuing.value || base === null || total === null) return

  let initialPayment: InitialPaymentChoice | null | undefined = undefined
  if (!props.local && total > 0) {
    const errors: {
      amount?: string
      method?: string
      reference?: string
      cashSession?: string
    } = {}
    const committed = issueAmountField.value ? issueAmountField.value.commit() : true
    const chosenAmount = issueAmount.value
    if (!committed || chosenAmount === null) {
      errors.amount = 'Saisissez un montant entier en FCFA (0 pour encaisser plus tard).'
    } else if (chosenAmount < 0) {
      errors.amount = 'Le montant encaissé ne peut pas être négatif.'
    } else if (chosenAmount > total) {
      errors.amount = 'Le montant encaissé ne peut pas dépasser le total de la facture.'
    }

    const chosenMethod = issueMethod.value
    const trimmedRef = issueReference.value.trim()
    if (chosenAmount !== null && chosenAmount > 0) {
      if (chosenMethod === null) {
        errors.method = 'Choisissez le mode de règlement.'
      } else {
        if (trimmedRef.length > REFERENCE_MAX_LENGTH) {
          errors.reference = `La référence compte au plus ${REFERENCE_MAX_LENGTH} caractères.`
        } else if (trimmedRef === '' && referenceRequired(chosenMethod, referenceMethods.value)) {
          errors.reference =
            'La référence est obligatoire pour ce mode de règlement (numéro de transaction ou de virement).'
        }
      }
    }

    issuePaymentErrors.value = errors
    if (Object.keys(errors).length > 0) return

    if (chosenAmount === 0) {
      initialPayment = null
    } else if (
      chosenAmount !== null &&
      chosenMethod !== null &&
      !(chosenAmount === total && chosenMethod === 'CASH' && trimmedRef === '')
    ) {
      initialPayment = {
        amount: chosenAmount,
        method: chosenMethod,
        reference: trimmedRef === '' ? null : trimmedRef,
        cash_session_id: chosenMethod === 'CASH' ? resolvedCashSessionId.value : null,
      }
    }
  }

  issueRequestedAt ??= currentInstant()
  let fingerprint: string
  try {
    fingerprint = await displayedLinesSha256(base)
  } catch {
    confirmingIssue.value = false
    generalErrors.value = [
      'Empreinte des lignes impossible à calculer sur ce navigateur (contexte non sécurisé) : rien n’a été envoyé.',
    ]
    await summaryBox.value?.focus()
    return
  }
  await afterIssue(
    await issueMutation.submit({
      name: 'IssueInvoice',
      path: { id: base.id },
      payload: buildIssuePayload({
        invoiceId: base.id,
        numberUsageId: issueMutation.effectId('number_usage_id'),
        documentId: issueMutation.effectId('document_id'),
        issuedAt: issueRequestedAt,
        totalGross: total,
        catalogSnapshotSha256: fingerprint,
        ...(initialPayment !== undefined ? { initialPayment } : {}),
      }),
      expectedVersion: base.draft_version,
    }),
  )
}

async function retryIssue(): Promise<void> {
  if (busy.value) return
  await afterIssue(await issueMutation.retry())
}

// --- Abandon du brouillon ----------------------------------------------------------------------

const ABANDON_REASON_ID = 'facture-abandon-motif'
const confirmingAbandon = ref(false)
const abandonReason = ref('')

function requestAbandon(): void {
  if (busy.value || baseline.value === null) return
  clearFeedback()
  confirmingAbandon.value = true
}

async function afterAbandon(result: MutationOutcome): Promise<void> {
  confirmingAbandon.value = false
  switch (result.kind) {
    case 'synced': {
      const invoice = (result.result as InvoiceResponse).data
      // Le formulaire n'a plus de saisie à protéger : la facture n'est plus modifiable.
      savedLines.value = lines.value.map((line) => ({ ...line }))
      setSalesFlash('Brouillon abandonné : il n’a ni numéro ni effet financier.')
      emit('abandoned', invoice)
      return
    }
    case 'conflict':
      needsReload.value = true
      return
    case 'refused':
      if (result.error.code === 'STATE_TRANSITION_REFUSED') {
        emit('stale')
        return
      }
      generalErrors.value = [result.error.message]
      await summaryBox.value?.focus()
      return
    case 'session-expired':
    case 'reauthentication-required':
      void revalidateSession().catch(() => undefined)
      return
    default:
      return
  }
}

async function confirmAbandon(): Promise<void> {
  const base = baseline.value
  if (abandoning.value || base === null) return
  const reason = abandonReason.value.trim()
  await afterAbandon(
    await abandonMutation.submit({
      name: 'AbandonInvoiceDraft',
      route: {
        method: 'POST',
        path: `/invoices/${encodeURIComponent(base.id)}/abandon`,
        expectedVersion: 'entity',
      },
      payload: { invoice_id: base.id, reason: reason === '' ? null : reason },
      expectedVersion: base.draft_version,
    }),
  )
}

async function retryAbandon(): Promise<void> {
  if (busy.value) return
  await afterAbandon(await abandonMutation.retry())
}

/** « Enregistré sur le serveur à… » tant que rien n'a changé depuis ; une nouvelle saisie l'efface. */
const saveStatus = computed(() => {
  const state = draftMutation.state.value
  if (state !== 'synced' && state !== 'saved-local') return draftMutation.saveState.value
  if (dirty.value) return 'idle'
  return state === 'synced' ? 'saved-server' : draftMutation.saveState.value
})
</script>

<template>
  <div class="space-y-6">
    <SaleStepsBar v-if="baseline !== null" :current="confirmingIssue ? 3 : 2" />

    <template v-if="!isWalkIn">
      <PatientIdentityHeader v-if="props.patient" :patient="props.patient" />
      <StateMessage v-else state="offline" title="Identité du patient non lue">
        La fiche du patient n’a pas pu être lue : la facture reste rattachée à son dossier, sans
        ressaisie.
      </StateMessage>
    </template>
    <div v-else-if="baseline !== null" class="card space-y-3 border-l-4 border-l-gold p-4">
      <p class="text-sm font-semibold text-ink">Client ponctuel (hors fichier patients)</p>
      <div class="grid gap-3 sm:grid-cols-2">
        <TextField
          v-model="editableWalkInName"
          label="Nom du client ponctuel"
          control-id="brouillon-client-ponctuel-nom"
          :maxlength="180"
          :disabled="busy"
          required
        />
        <TextField
          v-model="editableWalkInPhone"
          label="Téléphone (facultatif)"
          control-id="brouillon-client-ponctuel-telephone"
          :maxlength="32"
          :disabled="busy"
        />
      </div>
    </div>

    <p class="text-base">
      <span aria-hidden="true">✎ </span>
      <template v-if="baseline">Brouillon enregistré, sans numéro définitif.</template>
      <template v-else
        >Nouveau brouillon : rien n’est enregistré tant que vous n’avez pas cliqué sur « Enregistrer
        le brouillon ».</template
      >
    </p>

    <StateMessage v-if="held" state="conflict" title="Facture détenue par un poste préparé">
      Un poste préparé détient cette facture : elle ne se modifie ni ne s’émet depuis cet écran.
    </StateMessage>

    <StateMessage
      v-if="showCashWarning"
      state="conflict"
      title="Session de caisse fermée pour les espèces"
    >
      Aucune session de caisse n’est ouverte : ouvrez la caisse pour encaisser en espèces dès
      l’émission. Un encaissement par Mobile Money, virement, chèque ou à 0 FCFA (reste à encaisser
      plus tard) reste possible sans session ouverte.
      <template #action>
        <LinkButton :to="{ name: 'caisse' }" variant="secondary">Ouvrir la caisse</LinkButton>
      </template>
    </StateMessage>

    <div :id="GENERAL_ID" tabindex="-1">
      <ErrorSummary ref="summaryBox" :errors="summary" />
    </div>

    <StateMessage
      v-if="rightsSubject && mayRequestRights"
      state="conflict"
      title="Prix ou remise au-delà de vos droits"
    >
      Ces lignes dépassent ce que votre compte peut accorder. Demandez une autorisation à la gérante
      pour exactement ces lignes ; une fois accordée, enregistrez de nouveau le brouillon sans les
      modifier.
      <template #action>
        <AppButton variant="secondary" @click="askingRights = true"
          >Demander une autorisation</AppButton
        >
      </template>
    </StateMessage>
    <StateMessage v-if="rightsRequested" state="empty" title="Autorisation demandée">{{
      rightsRequested
    }}</StateMessage>
    <ApprovalRequestDialog
      :open="askingRights"
      :subject="rightsSubject"
      summary="Prix ou remises du brouillon de facture, pour exactement les lignes affichées."
      @requested="rightsRequestSent"
      @cancel="askingRights = false"
    />

    <StateMessage v-if="needsReload" state="conflict" title="Le brouillon a changé entre-temps">
      <p>
        Quelqu’un a modifié ce brouillon pendant votre saisie. Votre saisie est conservée. Relisez
        la version actuelle avant de choisir.
      </p>
      <p v-if="reloadProblem" class="mt-2 font-medium">{{ reloadProblem }}</p>
      <template v-if="latest">
        <p class="mt-2">
          Version actuelle : {{ latest.lines.length }} ligne{{
            latest.lines.length > 1 ? 's' : ''
          }}, total {{ formatMoney(latest.total_gross) }}.
        </p>
      </template>
      <template #action>
        <div class="flex flex-wrap gap-3">
          <AppButton
            v-if="latest === null"
            variant="primary"
            :pending="reloading"
            pending-label="Lecture…"
            @click="reloadDraft"
            >Relire le brouillon</AppButton
          >
          <template v-else>
            <AppButton variant="primary" @click="keepMine">Garder ma saisie</AppButton>
            <AppButton variant="secondary" @click="takeLatest"
              >Reprendre la version actuelle</AppButton
            >
          </template>
        </div>
      </template>
    </StateMessage>

    <StateMessage v-if="draftFailure" :state="draftFailure.state" :title="draftFailure.title">
      {{ draftMutation.failureMessage.value }}
      <template v-if="draftFailure.retry" #action>
        <AppButton variant="secondary" :pending="saving" @click="retrySave"
          >Réessayer l’enregistrement</AppButton
        >
      </template>
    </StateMessage>

    <StateMessage v-if="issueFailure" :state="issueFailure.state" :title="issueFailure.title">
      {{ issueMutation.failureMessage.value }}
      <template v-if="issueFailure.retry" #action>
        <AppButton variant="secondary" :pending="issuing" @click="retryIssue"
          >Réessayer l’émission</AppButton
        >
      </template>
    </StateMessage>

    <StateMessage v-if="issueNotice" state="offline" title="Émission peut-être déjà faite">
      {{ issueNotice }}
    </StateMessage>

    <StateMessage v-if="abandonFailure" :state="abandonFailure.state" :title="abandonFailure.title">
      {{ abandonMutation.failureMessage.value }}
      <template v-if="abandonFailure.retry" #action>
        <AppButton variant="secondary" :pending="abandoning" @click="retryAbandon"
          >Réessayer l’abandon</AppButton
        >
      </template>
    </StateMessage>

    <form novalidate aria-labelledby="titre-lignes" class="space-y-4" @submit.prevent="save">
      <div>
        <h2 id="titre-lignes" class="text-lg font-semibold">2. Quoi : articles et prestations</h2>
        <p class="mt-1 text-sm text-muted">
          Ajoutez des articles du catalogue (stockés ou hors stock), vérifiez la quantité et le
          prix, puis émettez la facture pour choisir l’encaissement et obtenir le reçu.
        </p>
      </div>

      <ul v-if="lines.length > 0" class="space-y-3">
        <DraftLineCard
          v-for="(line, index) in lines"
          :key="line.lineId"
          :ref="(element) => setCard(line.lineId, element)"
          :line="line"
          :index="index"
          :price-authority="priceAuthority"
          :discount-cap="discountCap"
          :errors="lineErrors[line.lineId] ?? {}"
          :show-stock="showStock"
          :disabled="busy"
          @update:line="updateLine(index, $event)"
          @remove="removeLine(index)"
        />
      </ul>
      <StateMessage v-else state="empty" title="Aucune ligne">
        Ajoutez un article du catalogue pour commencer la vente.
      </StateMessage>

      <CatalogPicker :control-id="CATALOG_ID" :disabled="busy" @pick="addItem" />
      <p v-if="itemNotice" role="status" class="text-sm font-medium text-primary">
        <span aria-hidden="true">✓ </span>{{ itemNotice }}
      </p>
      <AppButton v-if="priceAuthority" variant="secondary" :disabled="busy" @click="addFreeLine"
        >Ajouter une ligne hors catalogue</AppButton
      >

      <div
        class="rounded-xl border border-line bg-surface shadow-card p-4"
        role="group"
        aria-label="Total du brouillon"
      >
        <p class="text-base font-semibold" aria-live="polite">
          Total TTC :
          <span class="text-2xl font-bold tabular-nums" data-montant="total">{{
            totals.total === null ? 'à compléter' : formatMoney(totals.total)
          }}</span>
        </p>
        <p v-if="totals.totalError" class="text-sm font-medium text-danger">
          <span aria-hidden="true">⚠ </span>{{ totals.totalError }}
        </p>
        <p class="mt-1 text-sm text-muted">
          Montants entiers en FCFA, toutes taxes comprises, recalculés par le serveur. À l’étape
          suivante (« Émettre la facture »), vous indiquez le montant encaissé maintenant (total,
          acompte ou 0 FCFA) et le mode de règlement pour obtenir le reçu.
        </p>
      </div>

      <p v-if="nothingToSave" role="status" class="text-base">Aucune modification à enregistrer.</p>

      <div class="flex flex-wrap items-center gap-3">
        <AppButton type="submit" :pending="saving" pending-label="Enregistrement en cours…"
          >Enregistrer le brouillon</AppButton
        >
        <AppButton
          v-if="
            canIssue &&
            !held &&
            !lockedAfterLocalIssue &&
            lines.length > 0 &&
            (baseline === null || dirty)
          "
          variant="secondary"
          :disabled="busy"
          :pending="saving && pendingAutoIssue"
          pending-label="Enregistrement en cours…"
          @click="saveAndRequestIssue"
          >Enregistrer et émettre…</AppButton
        >
        <AppButton
          v-if="canIssue && baseline"
          variant="secondary"
          :disabled="!issueReady || saving || lockedAfterLocalIssue"
          :pending="issuing"
          pending-label="Émission en cours…"
          @click="requestIssue"
          >Émettre la facture</AppButton
        >
        <AppButton
          v-if="canAbandon && baseline && !props.local"
          variant="ghost"
          :disabled="busy"
          :pending="abandoning"
          pending-label="Abandon en cours…"
          @click="requestAbandon"
          >Abandonner le brouillon</AppButton
        >
        <SaveStatus :state="saveStatus" :at="savedAt" :time-zone="timeZone" />
      </div>
      <p v-if="canIssue && baseline && dirty" class="text-sm text-muted">
        Enregistrez le brouillon avant de l’émettre.
      </p>
      <ul
        v-else-if="canIssue && issueHints.length > 0"
        class="list-disc space-y-1 pl-5 text-sm text-muted"
      >
        <li v-for="hint in issueHints" :key="hint">{{ hint }}</li>
      </ul>
    </form>

    <ConfirmDialog
      :open="confirmingIssue"
      title="Émettre la facture ?"
      confirm-label="Émettre la facture"
      pending-label="Émission en cours…"
      :pending="issuing"
      tone="danger"
      @confirm="confirmIssue"
      @cancel="closeIssueConfirm"
    >
      <p>
        Total TTC :
        <strong>{{ totals.total === null ? '—' : formatMoney(totals.total) }}</strong> ({{
          lines.length
        }}
        ligne{{ lines.length > 1 ? 's' : '' }}).
      </p>
      <p class="mt-2">
        <strong>La facture émise ne pourra plus être modifiée.</strong> Elle reçoit un numéro
        définitif (attribué par le serveur ; sur un poste préparé sans connexion, pris dans la plage
        de ce poste et jamais renuméroté) et réserve le stock des articles stockés ; une erreur se
        corrigera par un avoir ou une contre-écriture.
      </p>
      <div
        v-if="confirmingIssue && !props.local && (totals.total ?? 0) > 0"
        class="mt-4 space-y-3 rounded-lg border border-line bg-canvas p-3"
      >
        <p class="text-sm font-semibold text-ink">
          3. Combien encaisser maintenant et par quel mode ?
        </p>
        <div
          class="grid gap-2 sm:grid-cols-3"
          role="group"
          aria-label="Choix de l’encaissement immédiat"
        >
          <button
            type="button"
            :disabled="issuing"
            :aria-pressed="issuePaymentMode === 'full'"
            class="min-h-11 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition"
            :class="
              issuePaymentMode === 'full'
                ? 'border-primary bg-primary text-primary-contrast shadow-sm'
                : 'border-line bg-surface text-ink hover:border-gold'
            "
            @click="selectIssuePaymentMode('full')"
          >
            Tout encaisser ({{ formatMoney(totals.total ?? 0) }})
          </button>
          <button
            type="button"
            :disabled="issuing"
            :aria-pressed="issuePaymentMode === 'partial'"
            class="min-h-11 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition"
            :class="
              issuePaymentMode === 'partial'
                ? 'border-primary bg-primary text-primary-contrast shadow-sm'
                : 'border-line bg-surface text-ink hover:border-gold'
            "
            @click="selectIssuePaymentMode('partial')"
          >
            Encaisser une partie (acompte)
          </button>
          <button
            type="button"
            :disabled="issuing"
            :aria-pressed="issuePaymentMode === 'later'"
            class="min-h-11 rounded-lg border px-3 py-2 text-left text-sm font-semibold transition"
            :class="
              issuePaymentMode === 'later'
                ? 'border-primary bg-primary text-primary-contrast shadow-sm'
                : 'border-line bg-surface text-ink hover:border-gold'
            "
            @click="selectIssuePaymentMode('later')"
          >
            Encaisser plus tard (0 FCFA)
          </button>
        </div>
        <MoneyField
          ref="issueAmountField"
          v-model="issueAmount"
          label="Montant encaissé maintenant"
          control-id="emission-montant-encaisse"
          hint="Montant entier en FCFA : totalité, acompte, ou 0 pour encaisser plus tard."
          :error="issuePaymentErrors.amount ?? null"
          :disabled="issuing"
        />
        <div
          class="rounded-lg border px-3 py-2.5 text-sm text-ink"
          :class="issueRecapTone"
          aria-live="polite"
        >
          <p v-if="issueAmount === null" class="font-semibold">
            Saisissez le montant de l’acompte encaissé maintenant (ou choisissez « Tout encaisser »
            / « Encaisser plus tard »).
          </p>
          <p v-else-if="issueAmount === 0" class="font-semibold">
            Aucun encaissement immédiat (0 FCFA) · Reste à encaisser :
            <strong class="tabular-nums" data-montant="reste-apres-emission">{{
              formatMoney(remainingAfterIssue)
            }}</strong>
          </p>
          <p v-else-if="remainingAfterIssue > 0" class="font-semibold">
            Acompte encaissé maintenant :
            <strong class="tabular-nums">{{ formatMoney(issueAmount) }}</strong>
            <template v-if="issueMethod"> ({{ paymentMethodLabel(issueMethod) }})</template> · Reste
            à encaisser :
            <strong class="tabular-nums" data-montant="reste-apres-emission">{{
              formatMoney(remainingAfterIssue)
            }}</strong>
          </p>
          <p v-else class="font-semibold">
            Encaissement complet maintenant :
            <strong class="tabular-nums">{{ formatMoney(issueAmount) }}</strong>
            <template v-if="issueMethod"> ({{ paymentMethodLabel(issueMethod) }})</template> · Reste
            à encaisser :
            <strong class="tabular-nums" data-montant="reste-apres-emission">{{
              formatMoney(remainingAfterIssue)
            }}</strong>
          </p>
        </div>

        <template v-if="(issueAmount ?? 0) > 0">
          <SelectField
            v-model="issueMethodValue"
            label="Mode de règlement"
            control-id="emission-mode-reglement"
            :options="ISSUE_METHOD_OPTIONS"
            :required="true"
            :error="issuePaymentErrors.method ?? null"
            :disabled="issuing"
          />
          <TextField
            v-if="issueMethod !== null && issueMethod !== 'CASH'"
            v-model="issueReference"
            label="Référence de transaction"
            control-id="emission-reference"
            :required="issueReferenceNeeded"
            :hint="
              issueReferenceNeeded
                ? 'Obligatoire pour ce mode (numéro Mobile Money ou virement).'
                : 'Facultative pour ce mode.'
            "
            :error="issuePaymentErrors.reference ?? null"
            :maxlength="REFERENCE_MAX_LENGTH"
            :disabled="issuing"
          />
          <StateMessage
            v-if="issueCashBlocked || issuePaymentErrors.cashSession"
            state="conflict"
            title="Session de caisse requise pour les espèces"
          >
            {{
              issuePaymentErrors.cashSession ??
              'Aucune session de caisse n’est ouverte : ouvrez la caisse, choisissez un autre mode de règlement, ou encaissez 0 FCFA.'
            }}
            <template #action>
              <LinkButton :to="{ name: 'caisse' }" variant="secondary">Ouvrir la caisse</LinkButton>
            </template>
          </StateMessage>
          <CashChangeHelper
            v-else-if="issueMethod === 'CASH'"
            ref="issueCashHelper"
            :due="issueAmount ?? 0"
            control-id="emission-especes-remises"
            :disabled="issuing"
          />
        </template>
      </div>
    </ConfirmDialog>

    <ConfirmDialog
      :open="confirmingAbandon"
      title="Abandonner ce brouillon ?"
      confirm-label="Abandonner le brouillon"
      pending-label="Abandon en cours…"
      :pending="abandoning"
      tone="danger"
      :initial-focus="`#${ABANDON_REASON_ID}`"
      @confirm="confirmAbandon"
      @cancel="confirmingAbandon = false"
    >
      <p>
        Le brouillon ne pourra plus être modifié ni émis. Il n’a pas de numéro : rien d’autre ne
        change (ni stock, ni pièce). Il reste visible dans la liste des factures.
      </p>
      <div class="mt-3">
        <TextAreaField
          v-model="abandonReason"
          label="Motif (facultatif)"
          hint="Conservé dans le journal d’audit."
          :control-id="ABANDON_REASON_ID"
          :maxlength="1000"
          :rows="3"
        />
      </div>
    </ConfirmDialog>
  </div>
</template>
