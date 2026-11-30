import { computed, ref, shallowRef, watch } from 'vue'

import { getConsultation, getVisualAcuityScales } from '@/app/services/consultations'
import type { MutationOutcome } from '@/app/services/mutations'
import { useMutation } from '@/app/services/useMutation'
import { canOnScreen, revalidateSession } from '@/app/session'
import type { FieldErrorItem } from '@/components/feedback/ErrorSummary.vue'
import {
  completionReasonError,
  type CompletionSummary,
  completionSummary,
} from '@/domain/clinical/completion'
import { cleanText } from '@/domain/clinical/fields'
import {
  DELIVERED_STEPS,
  type DeliveredStep,
  STEP_TITLES,
  workStatusLabel,
} from '@/domain/clinical/labels'
import {
  buildAmendPayload,
  buildCompletePayload,
  buildSaveStepPayload,
  consultationFromResult,
} from '@/domain/clinical/payload'
import { type RebaseConflict, rebaseConsultation } from '@/domain/clinical/rebase'
import { serverErrorTarget, serverFieldErrors } from '@/domain/clinical/serverErrors'
import { canonicalHash, stepsDigest } from '@/domain/clinical/snapshot'
import {
  blankDrafts,
  draftFromData,
  isStepDirty,
  type StepDataByName,
  type StepDrafts,
  type StepError,
  validateStep,
} from '@/domain/clinical/steps'
import type { Consultation, VisualAcuityScale } from '@/domain/contracts/generated'
import { newUlid } from '@/domain/values/ulid'

import { failureView } from './failureView'
import { useClinicalRead } from './useClinicalRead'

/** Conflit signalé après « Recharger la consultation » : valeur modifiée des deux côtés. */
export interface RebaseNotice {
  version: number
  conflicts: (RebaseConflict & { step: DeliveredStep })[]
}

/** Progression de l'enregistrement groupé de plusieurs rubriques modifiées. */
export interface SaveProgress {
  done: number
  total: number
  step: DeliveredStep
}

/** Rubriques affichées sur la fiche de consultation (sans « Centrage », retiré à la demande du cabinet). */
export const EDITOR_STEPS: readonly DeliveredStep[] = DELIVERED_STEPS.filter(
  (step) => step !== 'CENTERING',
)

/** Identifiant du champ « motif de la correction » et de celui de la justification d'absence. */
export const AMEND_REASON_ID = 'correction-motif'
export const FINISH_REASON_ID = 'terminer-justification'

/** Opération en cours autre que l'enregistrement d'une rubrique. */
type Operation = 'complete' | 'amend'

const MIN_REASON = 3

function setDraft<S extends DeliveredStep>(
  target: StepDrafts,
  step: S,
  value: StepDrafts[S],
): void {
  target[step] = value
}

function draftsFrom(consultation: Consultation): StepDrafts {
  const next = blankDrafts()
  const steps = consultation.steps as unknown as { [S in DeliveredStep]: StepDataByName[S] }
  const assign = <S extends DeliveredStep>(step: S): void => {
    setDraft(next, step, draftFromData(step, steps[step]))
  }
  for (const step of DELIVERED_STEPS) assign(step)
  return next
}

/**
 * Saisie d'une consultation en fiche unique (C01 à C04), EN LIGNE : lecture de la consultation, brouillons
 * des sept rubriques affichées sur une seule page, enregistrement groupé en un clic des seules rubriques
 * modifiées, conflit de version, finalisation et correction.
 *
 * - Une rubrique n'est dite enregistrée qu'après la RÉPONSE du serveur (`synced`) : le brouillon repart
 *   alors de ce que le serveur a renvoyé. Rien n'est conservé dans le navigateur.
 * - « Enregistrer » valide TOUTES les rubriques modifiées avant d'envoyer la moindre requête, puis les
 *   enregistre en séquence (en mettant à jour `expected_version` à chaque réponse). Un échec réseau ou
 *   transitoire garde la rubrique échouée avec sa même clé d'idempotence pour « Réessayer », puis poursuit
 *   les rubriques restantes.
 * - « Enregistrer et terminer » enregistre d'abord les rubriques modifiées sur le serveur, puis ouvre la
 *   boîte de confirmation sur l'état exact renvoyé par le serveur : rien de non enregistré n'est jamais figé.
 * - Un conflit de version (409) garde toute la saisie ; « Recharger la consultation » la rebase valeur par
 *   valeur sur la version actuelle (voir `domain/clinical/rebase`) et signale ce qui a changé des deux côtés.
 * - Un refus 422 par champ (`step.data.complaints.0.other_text`) s'affiche sous le champ et dans le résumé.
 * - « Terminer l'examen » (C03) fige la révision 1 ; une consultation terminée est en LECTURE SEULE.
 * - « Corriger » (C03, `clinical.amend`) rouvre la saisie avec un motif obligatoire ; « Enregistrer la
 *   correction » envoie les rubriques modifiées en UNE révision immuable.
 */
export function useConsultationEditor(consultationId: string) {
  const read = useClinicalRead<Consultation>(() => getConsultation(consultationId))
  const scalesRead = useClinicalRead<VisualAcuityScale[]>(() => getVisualAcuityScales())
  const mutation = useMutation()

  /** Consultation telle que le serveur l'a donnée (à l'ouverture, puis à chaque réponse). */
  const baseline = shallowRef<Consultation | null>(null)
  const drafts = ref<StepDrafts>(blankDrafts())
  /** Rubrique active dans le sommaire latéral (navigation rapide / focus). */
  const current = ref<DeliveredStep>('ANAMNESIS')
  const errors = ref<StepError[]>([])
  const notice = ref<string | null>(null)
  const announcement = ref('')
  const needsReload = ref(false)
  const reloading = ref(false)
  const rebased = ref<RebaseNotice | null>(null)
  /** Rubrique en cours d'enregistrement (ou en attente d'une reprise). */
  const pending = ref<{ step: DeliveredStep } | null>(null)
  /** Progression de la file d'enregistrement multi-rubriques. */
  const saveProgress = ref<SaveProgress | null>(null)
  /** Rubriques modifiées restant à envoyer après la rubrique en cours (reprises après « Réessayer »). */
  const remainingQueue = ref<DeliveredStep[]>([])
  /** Ouvrir la confirmation de finalisation dès que toutes les rubriques modifiées sont enregistrées. */
  const finishAfterSave = ref(false)
  /** Résumé d'erreurs (composant `ErrorSummary`, exposé par l'écran pour le focaliser). */
  const summaryBox = ref<{ focus: () => Promise<void> } | null>(null)

  /** Finalisation : boîte de confirmation, justification d'absence, erreur. */
  const finishOpen = ref(false)
  const finishReason = ref('')
  const finishError = ref<string | null>(null)
  /** Correction : mode actif, motif, erreur du motif. */
  const amending = ref(false)
  const amendReason = ref('')
  const amendReasonError = ref<string | null>(null)
  const operation = ref<Operation | null>(null)

  watch(
    read.data,
    (consultation) => {
      if (consultation === null || baseline.value !== null || consultation.id !== consultationId) {
        return
      }
      baseline.value = consultation
      drafts.value = draftsFrom(consultation)
    },
    { immediate: true },
  )

  const completed = computed(() => baseline.value?.status === 'COMPLETED')
  const canWrite = computed(() => canOnScreen('clinical.write'))
  const canComplete = computed(() => canOnScreen('clinical.complete'))
  const canAmend = computed(() => canOnScreen('clinical.amend'))
  const readOnly = computed(() => (completed.value ? !amending.value : !canWrite.value))
  const busy = computed(() => mutation.state.value === 'saving' || reloading.value)

  const scales = computed<readonly VisualAcuityScale[]>(() => scalesRead.data.value ?? [])
  const scalesReady = computed(() => scalesRead.state.value === 'ready')

  function dirtyOf(step: DeliveredStep): boolean {
    const saved = baseline.value
    if (saved === null) return false
    const data = saved.steps as unknown as { [S in DeliveredStep]: StepDataByName[S] }
    return isStepDirty(step, drafts.value[step], data[step] as never)
  }

  const dirtySteps = computed(() => DELIVERED_STEPS.filter((step) => dirtyOf(step)))
  const currentDirty = computed(() => !readOnly.value && dirtyOf(current.value))
  const anyDirty = computed(() => !readOnly.value && dirtySteps.value.length > 0)

  const stepIndex = computed(() => EDITOR_STEPS.indexOf(current.value))
  const isFirst = computed(() => stepIndex.value === 0)
  const isLast = computed(() => stepIndex.value === EDITOR_STEPS.length - 1)

  // --- Finalisation : récapitulatif -----------------------------------------------------------------

  const summary_ = computed<CompletionSummary | null>(() =>
    baseline.value === null
      ? null
      : completionSummary(
          baseline.value.steps as unknown as Parameters<typeof completionSummary>[0],
        ),
  )
  /** Pourquoi « Terminer l'examen » n'est pas proposé tout de suite (null : il l'est). */
  const finishBlocked = computed<string | null>(() => {
    if (baseline.value === null || baseline.value.status !== 'IN_PROGRESS') {
      return baseline.value?.status === 'DRAFT'
        ? 'Enregistrez au moins une rubrique avant de terminer l’examen.'
        : null
    }
    if (dirtySteps.value.length > 0) {
      return 'Enregistrez d’abord les étapes modifiées : seul ce qui est enregistré est figé.'
    }
    return null
  })
  const canFinish = computed(
    () =>
      canComplete.value &&
      baseline.value?.status === 'IN_PROGRESS' &&
      !amending.value &&
      !needsReload.value,
  )
  /** « Enregistrer et terminer » : accessible dès qu'il y a au moins une rubrique modifiée (même en brouillon). */
  const canSaveAndFinish = computed(
    () =>
      canComplete.value &&
      !completed.value &&
      !readOnly.value &&
      !amending.value &&
      !needsReload.value &&
      dirtySteps.value.length > 0,
  )

  // --- Erreurs ------------------------------------------------------------------------------------

  /** Message par contrôle, pour tous les champs de la fiche unique. */
  const errorMap = computed<Record<string, string>>(() => {
    const map: Record<string, string> = {}
    for (const error of errors.value) {
      map[error.controlId] =
        map[error.controlId] === undefined
          ? error.message
          : `${map[error.controlId]} ${error.message}`
    }
    return map
  })
  const summary = computed<FieldErrorItem[]>(() =>
    errors.value.map((error) => ({ fieldId: error.controlId, message: error.message })),
  )

  // Une erreur affichée se met à jour dès qu'une saisie change sur n'importe quelle rubrique.
  watch(
    drafts,
    () => {
      notice.value = null
      if (errors.value.length === 0) return
      const remaining: StepError[] = []
      for (const step of DELIVERED_STEPS) {
        const result = validateStep(step, drafts.value[step] as never)
        if (!result.ok) remaining.push(...result.errors)
      }
      errors.value = remaining
    },
    { deep: true },
  )

  async function showErrors(items: StepError[]): Promise<void> {
    errors.value = items
    await summaryBox.value?.focus()
  }

  // --- Navigation rapide entre rubriques ----------------------------------------------------------

  function setActiveSection(step: DeliveredStep): void {
    if (step !== current.value) current.value = step
  }

  function goTo(step: DeliveredStep): void {
    if (busy.value) return
    current.value = step
    notice.value = null
    const position = EDITOR_STEPS.indexOf(step)
    announcement.value =
      position === -1
        ? STEP_TITLES[step]
        : `Étape ${position + 1} sur ${EDITOR_STEPS.length} : ${STEP_TITLES[step]}`
  }

  // --- Enregistrement -----------------------------------------------------------------------------

  /** Reprend ce que le serveur a renvoyé : la rubrique enregistrée repart de sa réponse, les autres gardent leur saisie. */
  function adopt(next: Consultation, savedStep: DeliveredStep | null): void {
    const before = baseline.value
    const fresh = draftsFrom(next)
    const merged = blankDrafts()
    const assign = <S extends DeliveredStep>(step: S): void => {
      const beforeData =
        before === null
          ? null
          : (before.steps as unknown as { [T in DeliveredStep]: StepDataByName[T] })[step]
      const take =
        step === savedStep ||
        before === null ||
        beforeData === null ||
        !isStepDirty(step, drafts.value[step], beforeData as never)
      setDraft(merged, step, take ? fresh[step] : drafts.value[step])
    }
    for (const step of DELIVERED_STEPS) assign(step)
    baseline.value = next
    drafts.value = merged
  }

  /** Relit la consultation sur le serveur quand la réponse d'une commande n'a pas la forme attendue. */
  async function reconcile(savedStep: DeliveredStep | null): Promise<void> {
    await read.reload()
    const latest = read.data.value
    if (read.state.value === 'ready' && latest !== null && latest.id === consultationId) {
      adopt(latest, savedStep)
    }
  }

  /** Donnée envoyée par la dernière commande : les erreurs 422 du serveur s'y rapportent (indices de lignes). */
  let lastSent: { step: DeliveredStep; data: StepDataByName[DeliveredStep] } | null = null
  /** Rubriques de la dernière correction envoyée (les erreurs `steps.N.data.…` s'y rapportent). */
  let lastAmended: { step: DeliveredStep; data: StepDataByName[DeliveredStep] }[] = []

  /** Erreurs 422 d'une finalisation ou d'une correction : le message est rendu près du bouton concerné. */
  async function showOperationErrors(
    kind: Operation,
    fields: Readonly<Record<string, readonly string[]>>,
  ): Promise<void> {
    const items: StepError[] = []
    const messages: string[] = []
    for (const [key, list] of Object.entries(fields)) {
      const stepMatch = /^steps\.([0-9]+)\.data\.(.*)$/.exec(key)
      const complete = /^steps\.([A-Z_]+)/.exec(key)
      for (const message of list) {
        if (kind === 'amend' && stepMatch !== null) {
          const sent = lastAmended[Number(stepMatch[1])]
          if (sent !== undefined) {
            items.push({
              path: key,
              controlId: serverErrorTarget(
                sent.step,
                sent.data as never,
                `step.data.${stepMatch[2] ?? ''}`,
              ),
              message: `${STEP_TITLES[sent.step]} : ${message}`,
            })
            continue
          }
        }
        if (kind === 'complete' && complete !== null) {
          messages.push(
            `${STEP_TITLES[(complete[1] ?? 'ANAMNESIS') as DeliveredStep] ?? 'Rubrique'} : ${message}`,
          )
          continue
        }
        messages.push(message)
      }
    }
    if (kind === 'amend') {
      if ('reason' in fields) amendReasonError.value = (fields['reason'] ?? []).join(' ')
      const first = items[0]
      if (first !== undefined) {
        const owner = lastAmended.find((sent) =>
          first.message.startsWith(`${STEP_TITLES[sent.step]} :`),
        )
        if (owner !== undefined) setActiveSection(owner.step)
        await showErrors(items)
      } else if (messages.length > 0) {
        notice.value = messages.join(' ')
      }
      return
    }
    finishError.value = messages.join(' ')
  }

  async function afterOutcome(outcome: MutationOutcome): Promise<void> {
    const step = pending.value
    const kind = operation.value
    switch (outcome.kind) {
      case 'synced': {
        const next = consultationFromResult(outcome.result)
        if (kind !== null) {
          if (next !== null && next.id === consultationId) adopt(next, null)
          else await reconcile(null)
          if (kind === 'complete') {
            finishOpen.value = false
            finishReason.value = ''
            finishError.value = null
          } else {
            amending.value = false
            amendReason.value = ''
            amendReasonError.value = null
            lastAmended = []
          }
          operation.value = null
          errors.value = []
          rebased.value = null
          return
        }
        if (step !== null) {
          if (next !== null && next.id === consultationId) adopt(next, step.step)
          else await reconcile(step.step)
        }
        errors.value = []
        rebased.value = null
        pending.value = null
        return
      }
      case 'conflict':
        needsReload.value = true
        remainingQueue.value = []
        finishAfterSave.value = false
        if (kind === 'complete') finishOpen.value = false
        return
      case 'refused': {
        remainingQueue.value = []
        finishAfterSave.value = false
        if (outcome.error.status === 422 && kind !== null) {
          await showOperationErrors(kind, outcome.error.fields)
          return
        }
        if (outcome.error.status === 422 && lastSent !== null) {
          const items = serverFieldErrors(
            lastSent.step,
            lastSent.data as never,
            outcome.error.fields,
          )
          if (items.length > 0) {
            await showErrors(
              items.map((item) => ({ path: '', controlId: item.controlId, message: item.message })),
            )
          }
        }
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

  /**
   * « Enregistrer » : valide TOUTES les rubriques modifiées avant tout appel réseau, puis les enregistre
   * en séquence sur le serveur (chacune avec la version à jour renvoyée par le serveur). Retourne vrai
   * seulement si toutes les rubriques modifiées sont synchronisées sur le serveur.
   */
  async function save(): Promise<boolean> {
    if (
      busy.value ||
      baseline.value === null ||
      readOnly.value ||
      needsReload.value ||
      amending.value
    ) {
      return false
    }
    notice.value = null
    const queue = [...dirtySteps.value]
    if (queue.length === 0) {
      errors.value = []
      notice.value = 'Aucune modification à enregistrer.'
      return true
    }

    const allErrors: StepError[] = []
    const validated: { step: DeliveredStep; data: StepDataByName[DeliveredStep] }[] = []
    for (const step of queue) {
      const check = validateStep(step, drafts.value[step] as never)
      if (!check.ok) {
        allErrors.push(...check.errors)
      } else {
        validated.push({ step, data: check.data as StepDataByName[DeliveredStep] })
      }
    }
    if (allErrors.length > 0) {
      finishAfterSave.value = false
      await showErrors(allErrors)
      return false
    }

    errors.value = []
    rebased.value = null
    operation.value = null

    for (let index = 0; index < validated.length; index += 1) {
      const saved = baseline.value
      const item = validated[index]
      if (saved === null || item === undefined || needsReload.value) {
        saveProgress.value = null
        return false
      }
      if (!dirtyOf(item.step)) continue
      pending.value = { step: item.step }
      saveProgress.value = { done: index + 1, total: validated.length, step: item.step }
      remainingQueue.value = validated.slice(index + 1).map((entry) => entry.step)
      lastSent = { step: item.step, data: item.data }
      const outcome = await mutation.submit({
        name: 'SaveClinicalStep',
        path: { id: consultationId, step: item.step },
        payload: buildSaveStepPayload(consultationId, item.step, item.data as never),
        expectedVersion: saved.version,
      })
      await afterOutcome(outcome)
      if (outcome.kind !== 'synced') {
        saveProgress.value = null
        return false
      }
    }

    saveProgress.value = null
    remainingQueue.value = []
    return true
  }

  /** Alias explicite pour l'enregistrement groupé des rubriques modifiées. */
  const saveAllDirty = save

  /** « Réessayer l'enregistrement » : même commande, même clé d'idempotence, puis suite de la file si besoin. */
  async function retry(): Promise<void> {
    if (busy.value || (pending.value === null && operation.value === null)) return
    const wasStep = operation.value === null
    const wantFinish = finishAfterSave.value
    const outcome = await mutation.retry()
    await afterOutcome(outcome)
    if (!wasStep || outcome.kind !== 'synced' || needsReload.value) return
    if (remainingQueue.value.length > 0) {
      const ok = await save()
      if (!ok) return
    }
    if (
      wantFinish &&
      dirtySteps.value.length === 0 &&
      baseline.value?.status === 'IN_PROGRESS' &&
      !needsReload.value
    ) {
      finishAfterSave.value = false
      finishError.value = null
      finishOpen.value = true
    }
  }

  /** Relit la consultation et rebase la saisie sur la version actuelle (voir `rebaseConsultation`). */
  async function reloadFromServer(): Promise<void> {
    if (reloading.value) return
    reloading.value = true
    try {
      await read.reload()
      const latest = read.data.value
      const base = baseline.value
      if (read.state.value !== 'ready' || latest === null || latest.id !== consultationId) return
      if (base === null) return
      const result = rebaseConsultation(
        base.steps as unknown as Parameters<typeof rebaseConsultation>[0],
        latest.steps as unknown as Parameters<typeof rebaseConsultation>[1],
        drafts.value,
      )
      baseline.value = latest
      drafts.value = result.drafts
      needsReload.value = false
      pending.value = null
      saveProgress.value = null
      remainingQueue.value = []
      finishAfterSave.value = false
      operation.value = null
      errors.value = []
      if (latest.status === 'COMPLETED' && base.status !== 'COMPLETED') amending.value = false
      rebased.value = {
        version: latest.version,
        conflicts: DELIVERED_STEPS.flatMap((step) =>
          result.conflicts[step].map((conflict) => ({ ...conflict, step })),
        ),
      }
    } finally {
      reloading.value = false
    }
  }

  // --- Finalisation (C03) ---------------------------------------------------------------------------

  function openFinish(): void {
    if (busy.value || !canFinish.value || finishBlocked.value !== null) return
    finishError.value = null
    finishOpen.value = true
  }

  /**
   * « Enregistrer et terminer » : enregistre d'abord les rubriques modifiées sur le serveur, puis ouvre la
   * confirmation sur l'état exact enregistré (jamais sur un brouillon non envoyé).
   */
  async function saveAndOpenFinish(): Promise<void> {
    if (
      busy.value ||
      baseline.value === null ||
      !canComplete.value ||
      amending.value ||
      needsReload.value
    ) {
      return
    }
    if (dirtySteps.value.length > 0) {
      finishAfterSave.value = true
      const ok = await save()
      if (!ok) return
      finishAfterSave.value = false
    }
    if (
      baseline.value?.status === 'IN_PROGRESS' &&
      dirtySteps.value.length === 0 &&
      !needsReload.value
    ) {
      finishError.value = null
      finishOpen.value = true
    }
  }

  function closeFinish(): void {
    if (busy.value) return
    finishOpen.value = false
    finishError.value = null
  }

  async function confirmFinish(): Promise<void> {
    const saved = baseline.value
    const recap = summary_.value
    if (busy.value || saved === null || recap === null || !canFinish.value) return
    const reasonError = completionReasonError(recap, finishReason.value)
    if (reasonError !== null) {
      finishError.value = reasonError
      document.getElementById(FINISH_REASON_ID)?.focus()
      return
    }
    finishError.value = null
    let digest: string
    try {
      digest = await stepsDigest(saved.steps)
    } catch (error) {
      finishError.value =
        error instanceof Error ? error.message : 'L’empreinte du dossier n’a pas pu être calculée.'
      return
    }
    pending.value = null
    operation.value = 'complete'
    rebased.value = null
    await afterOutcome(
      await mutation.submit({
        name: 'CompleteConsultation',
        path: { id: consultationId },
        payload: buildCompletePayload(
          consultationId,
          newUlid(),
          digest,
          cleanText(finishReason.value),
        ),
        expectedVersion: saved.version,
      }),
    )
  }

  // --- Correction (C03) -----------------------------------------------------------------------------

  function startAmend(): void {
    if (busy.value || !completed.value || !canAmend.value) return
    amending.value = true
    amendReason.value = ''
    amendReasonError.value = null
    notice.value = null
  }

  /** Abandonne la correction : les saisies non envoyées sont perdues (confirmation demandée par l'écran). */
  function cancelAmend(): void {
    if (busy.value) return
    const saved = baseline.value
    amending.value = false
    amendReason.value = ''
    amendReasonError.value = null
    errors.value = []
    notice.value = null
    if (saved !== null) drafts.value = draftsFrom(saved)
  }

  async function submitAmend(): Promise<void> {
    const saved = baseline.value
    if (busy.value || saved === null || !amending.value || needsReload.value) return
    notice.value = null
    amendReasonError.value = null
    const reason = cleanText(amendReason.value)
    const changed = DELIVERED_STEPS.filter((step) => dirtyOf(step))

    const allErrors: StepError[] = []
    const sent: { step: DeliveredStep; data: StepDataByName[DeliveredStep] }[] = []
    for (const step of changed) {
      const validation = validateStep(step, drafts.value[step] as never)
      if (!validation.ok) {
        allErrors.push(...validation.errors)
      } else {
        sent.push({ step, data: validation.data as StepDataByName[DeliveredStep] })
      }
    }
    if (allErrors.length > 0) {
      await showErrors(allErrors)
      return
    }
    errors.value = []
    if (sent.length === 0) {
      notice.value = 'Aucune modification à enregistrer : modifiez au moins une étape.'
      return
    }
    if (reason === null || [...reason].length < MIN_REASON) {
      amendReasonError.value = `Le motif de la correction est obligatoire (${MIN_REASON} caractères au moins).`
      document.getElementById(AMEND_REASON_ID)?.focus()
      return
    }

    const steps = sent.map(({ step, data }) => ({ step, data: data as object }))
    let digest: string
    try {
      digest = await canonicalHash(steps)
    } catch (error) {
      notice.value =
        error instanceof Error
          ? error.message
          : 'L’empreinte de la correction n’a pas pu être calculée.'
      return
    }
    const payload = buildAmendPayload(saved, newUlid(), reason, steps, digest)
    if (payload === null) {
      notice.value = 'Cette consultation ne porte aucune révision : elle ne peut pas être corrigée.'
      return
    }
    lastAmended = sent
    pending.value = null
    operation.value = 'amend'
    rebased.value = null
    await afterOutcome(
      await mutation.submit({
        name: 'AmendConsultation',
        path: { id: consultationId },
        payload,
        expectedVersion: saved.version,
      }),
    )
  }

  // --- État affiché -------------------------------------------------------------------------------

  const failure = computed(() => failureView(mutation.state.value, mutation.error.value))
  /** Ce qu'on enregistre, pour les messages d'échec (« Étape … », « Finalisation », « Correction »). */
  const operationTitle = computed(() => {
    if (operation.value === 'complete') return 'Finalisation'
    if (operation.value === 'amend') return 'Correction'
    return pending.value === null ? '' : `Étape « ${STEP_TITLES[pending.value.step]} »`
  })

  /** « Enregistré sur le serveur » seulement après la réponse, et tant qu'aucune saisie n'a suivi. */
  const saveStatus = computed(() => {
    switch (mutation.state.value) {
      case 'saving':
        return 'saving' as const
      case 'synced':
        return anyDirty.value ? ('idle' as const) : ('saved-server' as const)
      case 'idle':
        return 'idle' as const
      case 'saved-local':
        return 'saved-local' as const
      case 'conflict':
        return needsReload.value ? ('failed' as const) : ('idle' as const)
      default:
        return 'failed' as const
    }
  })

  const statusLabel = computed(() =>
    baseline.value === null ? '' : workStatusLabel(baseline.value.status),
  )

  return {
    read,
    mutation,
    baseline,
    drafts,
    current,
    errors,
    errorMap,
    summary,
    summaryBox,
    notice,
    announcement,
    needsReload,
    reloading,
    rebased,
    pending,
    saveProgress,
    operation,
    operationTitle,
    completed,
    canWrite,
    canComplete,
    canAmend,
    readOnly,
    busy,
    scales,
    scalesReady,
    dirtySteps,
    currentDirty,
    anyDirty,
    stepIndex,
    isFirst,
    isLast,
    failure,
    saveStatus,
    statusLabel,
    completionRecap: summary_,
    finishBlocked,
    canFinish,
    canSaveAndFinish,
    finishOpen,
    finishReason,
    finishError,
    amending,
    amendReason,
    amendReasonError,
    setActiveSection,
    goTo,
    save,
    saveAllDirty,
    saveAndOpenFinish,
    retry,
    reloadFromServer,
    openFinish,
    closeFinish,
    confirmFinish,
    startAmend,
    cancelAmend,
    submitAmend,
  }
}
