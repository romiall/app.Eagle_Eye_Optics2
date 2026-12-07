import { readonly, shallowRef, watch } from 'vue'
import type { Workbox } from 'workbox-window'

import { hasUnsavedChanges } from '../unsavedChanges'
import {
  shouldCheckForUpdate,
  UPDATE_CHECK_PERIOD_MS,
  type UpdateCheckTrigger,
} from '../updateSchedule'
import { type UpdateReadiness, updateReadinessForThisDevice } from './vault'

/**
 * Mise à jour sûre de l'application (O06 ; `pwa.config.ts` : `registerType: 'prompt'`, `skipWaiting: false`,
 * `clientsClaim: false`).
 *
 * Trois temps :
 *  1. RECHERCHE. Un navigateur ne cherche une nouvelle version qu'à l'ouverture d'une page : le service la demande
 *     aussi au retour sur l'application (onglet visible, fenêtre qui reprend le focus, réseau revenu), lors de la
 *     navigation entre écrans, à intervalle régulier (5 min) et sur demande (`updateSchedule.ts`).
 *  2. CONTRÔLE DU POSTE (`updateReadinessForThisDevice`). Vérifie les pièces hors ligne en attente, la compatibilité
 *     de la release, les profils verrouillés, l'export récent et le stockage.
 *  3. INSTALLATION :
 *     - Si le poste est LIBRE (`decision === 'FREE'`, aucune pièce en attente ni avertissement) et qu'aucun formulaire
 *       n'a de saisie non enregistrée (`!hasUnsavedChanges`), la nouvelle version s'installe automatiquement et la page
 *       se recharge aussitôt, sans action manuelle requise.
 *     - Si le poste est LIBRE mais qu'une saisie est en cours (`hasUnsavedChanges`), l'installation attend la fin de la
 *       saisie (bandeau informatif affiché), puis s'applique automatiquement après un court délai (`AUTO_APPLY_SETTLE_MS`)
 *       pour laisser toute navigation post-enregistrement se terminer.
 *     - Si des pièces attendent ou qu'un point bloque (`decision === 'CONFIRM' | 'BLOCKED'`), rien n'est jamais imposé :
 *       le bandeau `UpdatePrompt` reste affiché et exige une action explicite après lecture.
 *
 * Rien n'est purgé : ni le coffre, ni le journal, ni les PDF ; la migration du schéma local est additive.
 */
export interface AppUpdateState {
  /** Ce navigateur a un service worker enregistré : une nouvelle version peut y être cherchée et installée. */
  supported: boolean
  /** Une nouvelle version est installée dans le navigateur et prête à prendre la main. */
  available: boolean
  /** Contrôle du poste (pièces en attente, compatibilité, export, stockage) pour cette installation. */
  readiness: UpdateReadiness | null
  /** Le contrôle du poste est en cours. */
  checking: boolean
  /** L'installation est lancée : la page se recharge dès que la nouvelle version prend la main. */
  applying: boolean
  /** L'installation n'a pas abouti dans le délai : la personne est invitée à recharger la page. */
  installStalled: boolean
  /** Une autre fenêtre a installé la nouvelle version : cette page garde l'ancien code et doit être rechargée. */
  reloadNeeded: boolean
  /** L'installation ou le rechargement automatique est différé le temps qu'une saisie en cours soit enregistrée. */
  deferredByUnsavedChanges: boolean
  /** Détails de la bannière dépliés (la bannière elle-même ne se masque jamais tant qu'une version attend). */
  expanded: boolean
  /** Une recherche de nouvelle version est en cours. */
  searching: boolean
  /** Le navigateur télécharge la nouvelle version (elle sera appliquée ou annoncée dès qu'elle est prête). */
  downloading: boolean
  /** Dernière recherche faite (millisecondes), null si aucune depuis l'ouverture de cette page. */
  lastCheckedAt: number | null
  /** La dernière recherche a échoué (serveur ou réseau). */
  searchFailed: boolean
}

/** Une installation qui n'a pas pris la main au bout de ce délai est déclarée « non aboutie » (ni rechargement, ni perte). */
export const INSTALL_STALL_MS = 20_000

/** Une page encore là ce délai après `reload()` n'a pas été rechargée : le rechargement a été refusé. */
export const RELOAD_REFUSED_MS = 5_000

/** Court délai après la fin d'une saisie avant d'appliquer automatiquement (laisse aboutir une éventuelle redirection). */
export const AUTO_APPLY_SETTLE_MS = 1_000

/** Ce que le service demande au navigateur : ses événements et ses minuteurs, remplaçables dans les tests. */
export interface UpdateEnvironment {
  now(): number
  /** La page est affichée (onglet visible). */
  visible(): boolean
  /** Le navigateur se dit en ligne. */
  online(): boolean
  /** Au moins un écran monté a une saisie non enregistrée : ne pas interrompre le travail en cours. */
  hasUnsavedChanges(): boolean
  /** Écoute le moment où toutes les saisies non enregistrées sont terminées ; rend la fonction de désabonnement. */
  onUnsavedChangesCleared(listener: () => void): () => void
  /** Écoute le retour sur l'application ; rend la fonction qui retire les écouteurs. */
  onReturn(listener: (trigger: 'return' | 'online') => void): () => void
  /** Minuteur périodique ; rend la fonction qui l'arrête. */
  every(milliseconds: number, task: () => void): () => void
  /** Délai unique ; rend la fonction qui l'annule. */
  later(milliseconds: number, task: () => void): () => void
  reload(): void
}

export function browserEnvironment(): UpdateEnvironment {
  return {
    now: () => Date.now(),
    visible: () => document.visibilityState === 'visible',
    online: () => navigator.onLine,
    hasUnsavedChanges: () => hasUnsavedChanges.value,
    onUnsavedChangesCleared(listener) {
      return watch(hasUnsavedChanges, (dirty) => {
        if (!dirty) listener()
      })
    },
    onReturn(listener) {
      const onVisibility = (): void => {
        if (document.visibilityState === 'visible') listener('return')
      }
      const onFocus = (): void => listener('return')
      const onOnline = (): void => listener('online')
      document.addEventListener('visibilitychange', onVisibility)
      window.addEventListener('focus', onFocus)
      window.addEventListener('online', onOnline)
      return () => {
        document.removeEventListener('visibilitychange', onVisibility)
        window.removeEventListener('focus', onFocus)
        window.removeEventListener('online', onOnline)
      }
    },
    every(milliseconds, task) {
      const id = window.setInterval(task, milliseconds)
      return () => window.clearInterval(id)
    },
    later(milliseconds, task) {
      const id = window.setTimeout(task, milliseconds)
      return () => window.clearTimeout(id)
    },
    reload: () => window.location.reload(),
  }
}

function initialState(): AppUpdateState {
  return {
    supported: false,
    available: false,
    readiness: null,
    checking: false,
    applying: false,
    installStalled: false,
    reloadNeeded: false,
    deferredByUnsavedChanges: false,
    expanded: false,
    searching: false,
    downloading: false,
    lastCheckedAt: null,
    searchFailed: false,
  }
}

const state = shallowRef<AppUpdateState>(initialState())
let workbox: Workbox | null = null
let environment: UpdateEnvironment = browserEnvironment()
let stopWatching: () => void = () => undefined
let cancelStall: () => void = () => undefined
let cancelAutoApply: () => void = () => undefined
let reloadRefused = false

export const appUpdateState = readonly(state)

function patch(changes: Partial<AppUpdateState>): void {
  state.value = { ...state.value, ...changes }
}

function triggerReload(fromApplying: boolean): void {
  cancelStall()
  cancelAutoApply()
  patch({
    deferredByUnsavedChanges: false,
    ...(fromApplying ? {} : { available: false, downloading: false }),
  })
  environment.reload()
  // Si la page est encore là après ce délai, le rechargement a été refusé (le navigateur demande confirmation quand
  // une saisie n'est pas enregistrée) : la nouvelle version est active mais cette page garde l'ancien code.
  cancelStall = environment.later(RELOAD_REFUSED_MS, () => {
    reloadRefused = true
    patch({
      applying: false,
      available: false,
      reloadNeeded: true,
      deferredByUnsavedChanges: false,
    })
  })
}

function executeApply(readiness: UpdateReadiness, confirmed: boolean): ApplyOutcome {
  if (readiness.decision === 'BLOCKED') return 'BLOCKED'
  if (readiness.decision === 'CONFIRM' && !confirmed) return 'NEEDS_CONFIRMATION'
  const instance = workbox
  if (instance === null || !state.value.available) return 'UNAVAILABLE'
  if (state.value.applying) return 'APPLIED'
  cancelAutoApply()
  patch({ applying: true, installStalled: false, deferredByUnsavedChanges: false })
  cancelStall()
  cancelStall = environment.later(INSTALL_STALL_MS, () =>
    patch({ applying: false, installStalled: true }),
  )
  instance.messageSkipWaiting()
  return 'APPLIED'
}

function tryAutoApply(readiness: UpdateReadiness, immediate: boolean): void {
  if (
    workbox === null ||
    !state.value.available ||
    state.value.applying ||
    state.value.installStalled ||
    reloadRefused ||
    readiness.decision !== 'FREE'
  ) {
    return
  }
  if (environment.hasUnsavedChanges()) {
    cancelAutoApply()
    patch({ deferredByUnsavedChanges: true })
    return
  }
  patch({ deferredByUnsavedChanges: false })
  if (immediate) {
    executeApply(readiness, false)
    return
  }
  cancelAutoApply()
  const activeWorkbox = workbox
  cancelAutoApply = environment.later(AUTO_APPLY_SETTLE_MS, () => {
    void (async () => {
      if (
        workbox !== activeWorkbox ||
        !state.value.available ||
        state.value.applying ||
        state.value.installStalled ||
        reloadRefused
      ) {
        return
      }
      if (environment.hasUnsavedChanges()) {
        patch({ deferredByUnsavedChanges: true })
        return
      }
      // Revérifie l'état du poste après l'enregistrement (ex. une pièce hors ligne vient peut-être d'être créée).
      const latest = await refreshUpdateReadiness()
      if (workbox !== activeWorkbox || !state.value.available || state.value.applying) return
      if (latest.decision !== 'FREE') {
        patch({ deferredByUnsavedChanges: false })
        return
      }
      if (environment.hasUnsavedChanges()) {
        patch({ deferredByUnsavedChanges: true })
        return
      }
      executeApply(latest, false)
    })()
  })
}

async function checkReadinessAndAutoApply(): Promise<UpdateReadiness> {
  const activeWorkbox = workbox
  const readiness = await refreshUpdateReadiness()
  if (workbox !== activeWorkbox) return readiness
  if (readiness.decision === 'FREE') {
    tryAutoApply(readiness, true)
  } else {
    cancelAutoApply()
    patch({ deferredByUnsavedChanges: false })
  }
  return readiness
}

/**
 * Branche l'annonce, la recherche et l'installation automatique sûre sur le service worker enregistré (aucun effet
 * sans service worker : serveur de développement, navigateur sans service worker). Rend la fonction qui débranche tout.
 */
export function watchServiceWorkerUpdates(
  instance: Workbox | null,
  env: UpdateEnvironment = browserEnvironment(),
): () => void {
  stopWatching()
  workbox = instance
  environment = env
  reloadRefused = false
  if (instance === null) {
    patch({ supported: false })
    return () => undefined
  }
  patch({ supported: true })

  const onInstalling = (): void => patch({ downloading: true })
  const onWaiting = (): void => {
    patch({ available: true, downloading: false, installStalled: false })
    void checkReadinessAndAutoApply()
  }
  const onRedundant = (): void => patch({ downloading: false })
  const onControlling = (): void => {
    cancelStall()
    cancelAutoApply()
    if (state.value.applying) {
      triggerReload(true)
      return
    }
    // Une autre fenêtre a installé la nouvelle version : cette page garde l'ancien code, dont les fichiers ne sont
    // plus précachés. Sans saisie non enregistrée, elle se recharge automatiquement ; sinon elle attend la fin de la
    // saisie pour éviter toute perte.
    if (!environment.hasUnsavedChanges()) {
      triggerReload(false)
      return
    }
    patch({
      reloadNeeded: true,
      available: false,
      downloading: false,
      deferredByUnsavedChanges: true,
    })
  }
  instance.addEventListener('installing', onInstalling)
  instance.addEventListener('waiting', onWaiting)
  instance.addEventListener('redundant', onRedundant)
  instance.addEventListener('controlling', onControlling)
  const stopReturn = env.onReturn((trigger) => void checkForUpdate(trigger))
  const stopPeriodic = env.every(UPDATE_CHECK_PERIOD_MS, () => void checkForUpdate('periodic'))
  const stopUnsaved = env.onUnsavedChangesCleared(() => {
    if (reloadRefused) return
    if (state.value.reloadNeeded && state.value.deferredByUnsavedChanges) {
      cancelAutoApply()
      cancelAutoApply = environment.later(AUTO_APPLY_SETTLE_MS, () => {
        if (workbox !== instance || !state.value.reloadNeeded || reloadRefused) return
        if (environment.hasUnsavedChanges()) return
        triggerReload(false)
      })
      return
    }
    if (
      state.value.available &&
      !state.value.applying &&
      !state.value.installStalled &&
      state.value.readiness?.decision === 'FREE'
    ) {
      tryAutoApply(state.value.readiness, false)
    }
  })

  stopWatching = () => {
    instance.removeEventListener('installing', onInstalling)
    instance.removeEventListener('waiting', onWaiting)
    instance.removeEventListener('redundant', onRedundant)
    instance.removeEventListener('controlling', onControlling)
    stopReturn()
    stopPeriodic()
    stopUnsaved()
    cancelStall()
    cancelAutoApply()
    stopWatching = () => undefined
  }
  return stopWatching
}

/**
 * Demande au navigateur de chercher une nouvelle version. Les recherches automatiques respectent le plancher et la
 * visibilité de la page (`updateSchedule.ts`) ; celle que la personne demande passe toujours, hors ligne exceptée.
 */
export async function checkForUpdate(trigger: UpdateCheckTrigger): Promise<void> {
  const instance = workbox
  if (instance === null) return
  const now = environment.now()
  if (trigger === 'manual' && !environment.online()) {
    // La personne a demandé une recherche sans réseau : elle doit le savoir, pas recevoir un silence.
    patch({ searchFailed: true, lastCheckedAt: now })
    return
  }
  const allowed = shouldCheckForUpdate({
    trigger,
    now,
    lastCheckAt: state.value.lastCheckedAt,
    visible: environment.visible(),
    online: environment.online(),
    searching: state.value.searching,
  })
  if (!allowed) return
  patch({ searching: true, searchFailed: false })
  try {
    await instance.update()
    patch({ searching: false, lastCheckedAt: now })
  } catch {
    // Serveur ou réseau injoignable : rien n'est perdu, la prochaine recherche réessaiera.
    patch({ searching: false, searchFailed: true, lastCheckedAt: now })
  }
  // Une version déjà annoncée peut avoir changé de statut pendant que la personne travaillait (pièces envoyées ou créées).
  if (state.value.available && !state.value.applying) await checkReadinessAndAutoApply()
}

export async function refreshUpdateReadiness(): Promise<UpdateReadiness> {
  patch({ checking: true })
  try {
    const readiness = await updateReadinessForThisDevice()
    patch({ readiness, checking: false })
    return readiness
  } catch {
    // Le poste n'a pas pu être lu : par prudence, l'installation reste à confirmer après synchronisation.
    const readiness: UpdateReadiness = {
      decision: 'BLOCKED',
      pendingCount: 0,
      reasons: [
        {
          code: 'COMPATIBILITY_UNKNOWN',
          blocking: true,
          message: 'Le poste n’a pas pu être vérifié : réessayez après avoir ouvert votre profil.',
        },
      ],
    }
    patch({ readiness, checking: false })
    return readiness
  }
}

export type ApplyOutcome = 'APPLIED' | 'BLOCKED' | 'NEEDS_CONFIRMATION' | 'UNAVAILABLE'

/**
 * Installe la nouvelle version : refusée si un motif bloque ; à confirmer explicitement (`confirmed`) si des pièces
 * attendent ou qu'un avertissement existe. La page se recharge quand la nouvelle version prend la main ; si elle ne le
 * fait pas dans `INSTALL_STALL_MS`, l'état `installStalled` invite à recharger la page à la main.
 */
export async function applyUpdate(confirmed: boolean): Promise<ApplyOutcome> {
  const readiness = await refreshUpdateReadiness()
  return executeApply(readiness, confirmed)
}

/** Recharge cette page (une autre fenêtre a installé la nouvelle version, ou l'installation n'a pas abouti). */
export function reloadApplication(): void {
  environment.reload()
}

/** Déplie ou replie les détails de la bannière ; la bannière elle-même reste affichée. */
export function toggleUpdateDetails(): void {
  patch({ expanded: !state.value.expanded })
}

export function resetAppUpdateForTests(): void {
  stopWatching()
  cancelStall()
  cancelAutoApply()
  reloadRefused = false
  workbox = null
  environment = browserEnvironment()
  state.value = initialState()
}
