import type { DocumentClinic } from '@/documents/data/clinic'
import type { CashSessionReportData } from '@/documents/data/financial'
import type {
  CashDayReport,
  CashMovementsKind,
  CashSessionReport,
  PaymentsMethod,
} from '@/domain/contracts/generated'

/**
 * Relevé de session et caisse du jour (B05, R01 minimal) : règles pures qui préparent l'affichage et le
 * modèle du PDF du relevé (`CASH_SESSION_REPORT`, produit sur le poste). Aucun montant n'est calculé
 * autrement qu'à partir des faits rendus par le serveur ; aucun état « payé ».
 *
 * Tiroir espèces du PDF : le modèle attend fond + encaissés − remboursés + entrées − sorties = attendu.
 * Une contre-écriture d'un encaissement en espèces n'est pas une sortie d'argent : elle est déduite des
 * encaissés (« encaissés nets »), comme dans la projection du serveur (`theoretical_cash`).
 */

const MOVEMENT_LABELS: Readonly<Record<CashMovementsKind, string>> = {
  DEPOSIT: 'Entrée d’espèces hors vente',
  WITHDRAWAL: 'Sortie d’espèces hors vente',
  EXPENSE: 'Dépense',
  OPENING_CORRECTION: 'Correction d’ouverture',
}

export function cashMovementLabel(kind: CashMovementsKind): string {
  return MOVEMENT_LABELS[kind]
}

/** Nom affichable d'un compte : celui rendu par le serveur, sinon un identifiant court (jamais inventé). */
export function accountLabel(name: string | null, id: string): string {
  return name !== null && name.trim() !== '' ? name : `Compte …${id.slice(-6)}`
}

/** Espèces attendues du relevé : la photographie figée d'une session close, sinon la projection. */
export function reportExpected(report: CashSessionReport): number {
  const session = report.session
  return session.closed_at !== null && session.expected_amount !== null
    ? session.expected_amount
    : session.theoretical_cash
}

/**
 * Données du PDF du relevé d'une session, depuis la ressource du serveur. Une session close dont les
 * espèces attendues figées ne correspondent plus aux faits (contre-écriture postérieure à la clôture) est
 * refusée par le modèle : le PDF n'est pas produit, l'écran le dit (jamais un relevé arrangé).
 */
export function cashSessionReportData(
  report: CashSessionReport,
  clinic: DocumentClinic,
  templateVersion: string,
): CashSessionReportData {
  const session = report.session
  return {
    templateVersion,
    sessionId: session.id,
    cashierName: accountLabel(session.cashier_name, session.cashier_id),
    openedAt: session.opened_at,
    closedAt: session.closed_at,
    openingAmount: session.opening_amount,
    cashReceived: report.cash_received - report.cash_reversed,
    cashRefunded: report.cash_refunded,
    cashIn: report.movements_in,
    cashOut: report.movements_out,
    expectedAmount: reportExpected(report),
    countedAmount: session.closed_at === null ? null : session.counted_amount,
    variance: session.closed_at === null ? null : session.variance,
    varianceReason: session.variance_reason,
    otherMethods: report.other_methods.map((entry) => ({
      method: entry.method,
      count: entry.count,
      amount: entry.amount,
    })),
    movements: report.movements.map((movement) => ({
      at: movement.occurred_at,
      label:
        movement.reason === null || movement.reason === ''
          ? cashMovementLabel(movement.kind)
          : `${cashMovementLabel(movement.kind)} : ${movement.reason}`,
      amount: movement.signed_amount,
    })),
    receipts: report.payments
      .filter(
        (payment): payment is typeof payment & { receipt_number: string } =>
          payment.receipt_number !== null,
      )
      .map((payment) => ({
        receiptNumber: payment.receipt_number,
        effectiveAt: payment.effective_at,
        method: payment.method,
        amount: payment.amount,
        invoiceNumber: payment.invoice_number ?? '—',
      })),
    journal: report.journal.map((entry) => {
      const extras = [
        entry.patient_name,
        entry.detail,
        entry.reference ? `Réf. ${entry.reference}` : null,
      ].filter((value): value is string => value !== null && value !== '')
      return {
        at: entry.occurred_at,
        entryType: entry.entry_type,
        label: entry.label,
        detail: extras.length > 0 ? extras.join(' · ') : null,
        method: entry.method,
        amount: entry.signed_amount,
      }
    }),
    clinic,
  }
}

/** Ligne de la caisse du jour, par mode : encaissé, contre-écritures, remboursements, net. */
export interface DayMethodRow {
  method: PaymentsMethod
  count: number
  collected: number
  reversed: number
  refunded: number
  net: number
}

export function dayMethodRows(report: CashDayReport): DayMethodRow[] {
  return report.collections.map((entry) => ({
    method: entry.method,
    count: entry.payments_count,
    collected: entry.payments_amount,
    reversed: entry.reversals_amount,
    refunded: entry.refunds_amount,
    net: entry.net_amount,
  }))
}

/** Espèces nettes du jour (tiroir), distinctes des autres modes rapprochés à part. */
export function dayCashNet(report: CashDayReport): number {
  return report.collections.find((entry) => entry.method === 'CASH')?.net_amount ?? 0
}

/** Somme nette des modes hors espèces (mobile money, virement, chèque, autre). */
export function dayOtherNet(report: CashDayReport): number {
  return report.collections
    .filter((entry) => entry.method !== 'CASH')
    .reduce((total, entry) => total + entry.net_amount, 0)
}

/** Synthèse Entrées / Sorties / Espèces attendues d'une session de caisse. */
export interface SessionCashSummary {
  openingAmount: number
  /** Ventes encaissées en espèces, nettes de contre-écritures (avant remboursements). */
  salesCashNet: number
  /** Entrées d'espèces hors vente (dépôts + corrections d'ouverture positives). */
  nonSaleCashIn: number
  depositsCash: number
  openingCorrectionsIn: number
  /** Total des entrées dans le tiroir espèces. */
  cashEntriesTotal: number
  /** Ventes encaissées hors tiroir (Mobile Money, virement, chèque, autre). */
  otherMethodsSalesTotal: number
  /** Total de toutes les entrées constatées sur la session (espèces + autres modes). */
  allEntriesTotal: number
  /** Dépenses réglées depuis le tiroir espèces. */
  expensesCash: number
  /** Sorties d'espèces hors vente (coffre, banque). */
  withdrawalsCash: number
  openingCorrectionsOut: number
  /** Remboursements versés en espèces. */
  cashRefunded: number
  /** Total des sorties du tiroir espèces. */
  cashExitsTotal: number
  /** Espèces attendues dans le tiroir (projection serveur ou montant figé à la clôture). */
  expectedInDrawer: number
}

export function sessionCashSummary(report: CashSessionReport): SessionCashSummary {
  const salesCashNet = report.cash_received - report.cash_reversed
  let depositsCash = 0
  let openingCorrectionsIn = 0
  let expensesCash = 0
  let withdrawalsCash = 0
  let openingCorrectionsOut = 0
  for (const movement of report.movements) {
    if (movement.kind === 'DEPOSIT') depositsCash += Math.max(0, movement.signed_amount)
    else if (movement.kind === 'EXPENSE') expensesCash += Math.abs(movement.signed_amount)
    else if (movement.kind === 'WITHDRAWAL') withdrawalsCash += Math.abs(movement.signed_amount)
    else if (movement.kind === 'OPENING_CORRECTION') {
      if (movement.signed_amount >= 0) openingCorrectionsIn += movement.signed_amount
      else openingCorrectionsOut += Math.abs(movement.signed_amount)
    }
  }
  const nonSaleCashIn = report.movements_in
  const cashEntriesTotal = salesCashNet + nonSaleCashIn
  const otherMethodsSalesTotal = report.other_methods.reduce((sum, entry) => sum + entry.amount, 0)
  const cashExitsTotal = report.movements_out + report.cash_refunded
  return {
    openingAmount: report.session.opening_amount,
    salesCashNet,
    nonSaleCashIn,
    depositsCash,
    openingCorrectionsIn,
    cashEntriesTotal,
    otherMethodsSalesTotal,
    allEntriesTotal: cashEntriesTotal + otherMethodsSalesTotal,
    expensesCash,
    withdrawalsCash,
    openingCorrectionsOut,
    cashRefunded: report.cash_refunded,
    cashExitsTotal,
    expectedInDrawer: reportExpected(report),
  }
}

/** Synthèse Entrées / Sorties / Espèces attendues de la caisse du jour. */
export interface DayCashSummary {
  /** Ventes encaissées en espèces (nettes de contre-écritures, avant remboursements). */
  salesCashCollected: number
  /** Ventes encaissées hors espèces (Mobile Money, virement, chèque, autre). */
  salesOtherCollected: number
  /** Total des ventes encaissées du jour (tous modes, nettes de contre-écritures). */
  salesTotalCollected: number
  /** Entrées d'espèces hors vente (avec motif). */
  depositsTotal: number
  depositsCount: number
  openingCorrectionsIn: number
  /** Total de toutes les entrées du jour (ventes encaissées + entrées hors vente). */
  entriesTotal: number
  /** Dépenses du jour (tous canaux confondus + ventilation tiroir / hors tiroir). */
  expensesTotal: number
  expensesCount: number
  expensesCashTotal: number
  expensesOtherTotal: number
  /** Sorties d'espèces hors vente (coffre, banque). */
  withdrawalsTotal: number
  withdrawalsCount: number
  openingCorrectionsOut: number
  /** Remboursements du jour (espèces + autres modes). */
  refundsCash: number
  refundsOther: number
  refundsTotal: number
  /** Total de toutes les sorties du jour (dépenses + sorties hors vente + remboursements). */
  exitsTotal: number
  /** Espèces attendues dans les tiroirs encore ouverts. */
  expectedInOpenDrawers: number
  openSessionsCount: number
}

export function dayCashSummary(report: CashDayReport): DayCashSummary {
  let salesCashCollected = 0
  let salesOtherCollected = 0
  let refundsCash = 0
  let refundsOther = 0
  for (const entry of report.collections) {
    const collectedNetOfReversals = entry.payments_amount - entry.reversals_amount
    if (entry.method === 'CASH') {
      salesCashCollected += collectedNetOfReversals
      refundsCash += entry.refunds_amount
    } else {
      salesOtherCollected += collectedNetOfReversals
      refundsOther += entry.refunds_amount
    }
  }
  const ms = report.movements_summary
  const depositsTotal = ms?.deposits_total ?? 0
  const depositsCount = ms?.deposits_count ?? 0
  const openingCorrectionsIn = ms?.opening_corrections_in ?? 0
  const expensesTotal = ms?.expenses_total ?? 0
  const expensesCount = ms?.expenses_count ?? 0
  const expensesCashTotal = ms?.expenses_cash_total ?? 0
  const expensesOtherTotal = ms?.expenses_other_total ?? 0
  const withdrawalsTotal = ms?.withdrawals_total ?? 0
  const withdrawalsCount = ms?.withdrawals_count ?? 0
  const openingCorrectionsOut = ms?.opening_corrections_out ?? 0
  const salesTotalCollected = salesCashCollected + salesOtherCollected
  const refundsTotal = refundsCash + refundsOther
  const openSessions = report.sessions.filter((session) => session.closed_at === null)
  const expectedInOpenDrawers = openSessions.reduce(
    (sum, session) => sum + session.theoretical_cash,
    0,
  )
  return {
    salesCashCollected,
    salesOtherCollected,
    salesTotalCollected,
    depositsTotal,
    depositsCount,
    openingCorrectionsIn,
    entriesTotal: salesTotalCollected + depositsTotal + openingCorrectionsIn,
    expensesTotal,
    expensesCount,
    expensesCashTotal,
    expensesOtherTotal,
    withdrawalsTotal,
    withdrawalsCount,
    openingCorrectionsOut,
    refundsCash,
    refundsOther,
    refundsTotal,
    exitsTotal: expensesTotal + withdrawalsTotal + openingCorrectionsOut + refundsTotal,
    expectedInOpenDrawers,
    openSessionsCount: openSessions.length,
  }
}
