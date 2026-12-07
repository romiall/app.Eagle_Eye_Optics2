import { computed, ref, shallowRef, watch } from 'vue'

import { clinicToday } from '@/app/clinicTime'
import {
  getCashSessionReport,
  getCurrentCashSessionWithContext,
  listCashSessions,
} from '@/app/services/billing'
import { loadLocalDrawerDelta } from '@/app/services/localCash'
import { canOnScreen, moduleOpenOnScreen, session as appSession } from '@/app/session'
import { sessionCashSummary, type SessionCashSummary } from '@/domain/billing/cashReport'
import type {
  CashSession,
  CashSessionReport,
  LastClosedCashSession,
} from '@/domain/contracts/generated'

/**
 * État réactif partagé du tiroir-caisse du compte connecté : alimente la carte verticale persistante
 * « État de la caisse » à droite des écrans d’argent et de vente, la tuile « Montant en caisse » de
 * l’accueil, et le contrôle d’ouverture matinale. Lecture seule sur le serveur ; aucun montant n’est
 * inventé lorsque la lecture a échoué ou n’a pas encore abouti.
 */
export interface CashDrawerSnapshot {
  session: CashSession | null
  report: CashSessionReport | null
  summary: SessionCashSummary | null
  lastClosed: LastClosedCashSession | null
  localDelta: number
  /** Espèces attendues dans le tiroir (incluant d’éventuelles dépenses locales en attente), ou null si caisse fermée / inconnue. */
  drawerAmount: number | null
  /** Jour civil ISO pour lequel la fenêtre matinale d’ouverture de caisse a été différée (autres modes). */
  morningGateDismissedDay: string | null
  loading: boolean
  loaded: boolean
  unavailable: boolean
  serverAsOf: string | null
  accountId: string | null
}

const currentSession = shallowRef<CashSession | null>(null)
const currentReport = shallowRef<CashSessionReport | null>(null)
const lastClosedSession = shallowRef<LastClosedCashSession | null>(null)
const morningGateDismissedDay = ref<string | null>(null)
const localDelta = ref(0)
const loading = ref(false)
const loaded = ref(false)
const unavailable = ref(false)
const serverAsOf = ref<string | null>(null)
const loadedAccountId = ref<string | null>(null)

let inflight: Promise<void> | null = null
let generation = 0

export function resetCashDrawerState(): void {
  generation += 1
  inflight = null
  currentSession.value = null
  currentReport.value = null
  lastClosedSession.value = null
  morningGateDismissedDay.value = null
  localDelta.value = 0
  loading.value = false
  loaded.value = false
  unavailable.value = false
  serverAsOf.value = null
  loadedAccountId.value = null
}

/** Diffère la fenêtre d’ouverture matinale pour la journée civile en cours (autres modes hors espèces). */
export function dismissMorningCashGateForToday(): void {
  morningGateDismissedDay.value = clinicToday().toString()
}

watch(
  () => [appSession.status, appSession.account?.id ?? null],
  ([status, accountId]) => {
    if (
      status !== 'authenticated' ||
      (loadedAccountId.value !== null && loadedAccountId.value !== accountId)
    ) {
      resetCashDrawerState()
    }
  },
  { flush: 'sync' },
)

export function canViewCashDrawer(): boolean {
  return (
    appSession.status === 'authenticated' &&
    moduleOpenOnScreen('sales') &&
    (canOnScreen('cash.own_session') || canOnScreen('cash.manage'))
  )
}

export const cashDrawer = computed<CashDrawerSnapshot>(() => {
  const accountId = appSession.account?.id ?? null
  if (loadedAccountId.value !== null && loadedAccountId.value !== accountId) {
    return {
      session: null,
      report: null,
      summary: null,
      lastClosed: null,
      localDelta: 0,
      drawerAmount: null,
      morningGateDismissedDay: morningGateDismissedDay.value,
      loading: loading.value,
      loaded: false,
      unavailable: false,
      serverAsOf: null,
      accountId,
    }
  }
  const session = currentSession.value
  const report = currentReport.value
  const summary = report === null ? null : sessionCashSummary(report)
  const drawerAmount =
    session !== null ? Math.max(0, session.theoretical_cash + localDelta.value) : null
  return {
    session,
    report,
    summary,
    lastClosed: lastClosedSession.value,
    localDelta: localDelta.value,
    drawerAmount,
    morningGateDismissedDay: morningGateDismissedDay.value,
    loading: loading.value,
    loaded: loaded.value,
    unavailable: unavailable.value,
    serverAsOf: serverAsOf.value,
    accountId,
  }
})

/**
 * Relit la session de caisse ouverte (et son résumé) depuis le serveur. Peut être appelée après
 * n’importe quelle opération financière (vente, encaissement, dépense, mouvement, ouverture, clôture).
 */
export async function refreshCashDrawer(options: { force?: boolean } = {}): Promise<void> {
  const accountId = appSession.account?.id ?? null
  if (!canViewCashDrawer() || accountId === null) {
    resetCashDrawerState()
    return
  }
  if (loadedAccountId.value !== null && loadedAccountId.value !== accountId) {
    resetCashDrawerState()
  }
  if (inflight !== null && options.force !== true) {
    return inflight
  }

  const run = ++generation
  loading.value = true
  unavailable.value = false

  const task = (async (): Promise<void> => {
    try {
      let openSession: CashSession | null = null
      let lastClosed: LastClosedCashSession | null = null
      let asOf: string | null = null

      if (canOnScreen('cash.own_session')) {
        const current = await getCurrentCashSessionWithContext()
        if (run !== generation) return
        openSession = current.data.session
        lastClosed = current.data.lastClosed
        asOf = current.freshness.serverAsOf
      }

      // Si le compte gère toutes les caisses et n’a pas sa propre session ouverte, lire une session ouverte du cabinet.
      if (openSession === null && canOnScreen('cash.manage')) {
        const openPage = await listCashSessions({ state: 'open', page: 1 })
        if (run !== generation) return
        openSession = openPage.data.data[0] ?? null
        asOf = asOf ?? openPage.freshness.serverAsOf
      }

      let report: CashSessionReport | null = null
      let delta = 0
      if (openSession !== null) {
        const [reportResult, local] = await Promise.all([
          getCashSessionReport(openSession.id).catch(() => null),
          loadLocalDrawerDelta(openSession.id).catch(() => 0),
        ])
        if (run !== generation) return
        report = reportResult?.data ?? null
        delta = local
      }

      if (lastClosed === null && canOnScreen('cash.manage')) {
        const closedPage = await listCashSessions({ state: 'closed', page: 1 }).catch(() => null)
        if (run !== generation) return
        const first = closedPage?.data.data[0] ?? null
        if (first !== null && first.closed_at !== null && first.counted_amount !== null) {
          lastClosed = {
            id: first.id,
            cash_register_id: first.cash_register_id,
            counted_amount: first.counted_amount,
            opened_at: first.opened_at,
            closed_at: first.closed_at,
          }
        }
      }

      currentSession.value = openSession
      currentReport.value = report
      lastClosedSession.value = lastClosed
      localDelta.value = delta
      serverAsOf.value = asOf
      loadedAccountId.value = accountId
      loaded.value = true
      unavailable.value = false
    } catch {
      if (run !== generation) return
      unavailable.value = true
      loaded.value = true
      loadedAccountId.value = accountId
    } finally {
      if (run === generation) {
        loading.value = false
        inflight = null
      }
    }
  })()

  inflight = task
  return task
}
