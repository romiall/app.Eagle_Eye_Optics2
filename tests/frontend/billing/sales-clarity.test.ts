import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CASH_MOVEMENT_LABELS } from '@/domain/approvals/approvals'
import { cashMovementLabel, dayCashSummary, sessionCashSummary } from '@/domain/billing/cashReport'
import { MOVEMENT_KIND_LABELS } from '@/domain/cash/movements'
import type { CashDayReport, CashSessionReport } from '@/domain/contracts/generated'

import {
  buttonByName,
  callsTo,
  CASHIER,
  click,
  dialogButton,
  draftInvoice,
  forbiddenWordsIn,
  INVOICE_ID,
  issuedInvoice,
  json,
  MANAGER,
  openApp,
  openSession,
  resetSales,
  salesPatient,
  SESSION_ID,
  stubSalesApi,
  textOf,
  typeInto,
} from './support'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-15T09:00:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  resetSales()
})

describe('clarté de la page « Ventes » et de la carte latérale « État de la caisse »', () => {
  it('recentre /ventes sur Ventes et Caisse avec la carte latérale « État de la caisse »', async () => {
    const api = stubSalesApi({ permissions: MANAGER })
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ opening_amount: 10000, theoretical_cash: 35000 }) }),
    )
    const { root, unmount } = await openApp('/ventes')

    const headings = [...root.querySelectorAll('h2')].map((h) => h.textContent?.trim())
    expect(headings).toEqual(['Ventes', 'Caisse', 'État de la caisse'])

    const cards = [...root.querySelectorAll('main a')].map((a) => a.textContent?.trim() ?? '')
    expect(cards[0]).toContain('Nouvelle vente')
    expect(root.querySelector('main a')?.getAttribute('href')).toBe('/ventes/factures/nouvelle')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-caisse-carte="solde"]')?.textContent).toMatch(/35\s*000/),
    )
    expect(forbiddenWordsIn(root)).toEqual([])

    unmount()
  })

  it('affiche sur /ventes/factures le total, l’encaissé, le reste, les actions directes et l’état de caisse', async () => {
    const api = stubSalesApi({ permissions: [...MANAGER, 'payment.reverse'] })
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ opening_amount: 5000, theoretical_cash: 25000 }) }),
    )
    api.on('GET', /^\/api\/v1\/invoices$/, () =>
      json(200, {
        data: [
          {
            id: INVOICE_ID,
            number: 'TEST-FAC-2026-000001',
            status: 'ISSUED',
            patient_id: '01J9ZXK4M2Q8R7S6T5V4W30011',
            patient: {
              id: '01J9ZXK4M2Q8R7S6T5V4W30011',
              record_number: 'TEST-P-000001',
              last_name: 'PATIENT FICTIF',
              first_names: 'Élodie Marie',
            },
            total_gross: 35000,
            balance_due: 15000,
            issued_at: '2026-10-15T08:45:00.000Z',
            created_at: '2026-10-15T08:40:00.000Z',
          },
        ],
        meta: { current_page: 1, last_page: 1, per_page: 25, total: 1 },
      }),
    )
    const { root, unmount } = await openApp('/ventes/factures')

    expect(root.querySelector('h1')?.textContent?.trim()).toBe('Ventes')
    const text = textOf(root)
    expect(text).toContain('Nouvelle vente')
    expect(text).toMatch(/encaissé\s*:\s*20\s*000/i)
    expect(text).toMatch(/reste à encaisser\s*:\s*15\s*000/i)
    expect(text).toContain('Encaisser le reste')
    expect(text).toContain('Ouvrir / Imprimer')
    expect(text).toContain('Corriger ou rembourser')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-caisse-carte="solde"]')?.textContent).toMatch(/25\s*000/),
    )
    expect(forbiddenWordsIn(root)).toEqual([])

    unmount()
  })

  it('permet de cocher puis décocher « Remise 100 % » en 1 clic sur une ligne de brouillon sans mot interdit', async () => {
    const api = stubSalesApi({ permissions: MANAGER })
    api.on('GET', /^\/api\/v1\/patients\/([^/]+)$/, () => json(200, { data: salesPatient() }))
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ theoretical_cash: 10000 }) }),
    )
    api.on('GET', /^\/api\/v1\/invoices\/([^/]+)$/, () => json(200, { data: draftInvoice() }))
    const { root, unmount } = await openApp(`/ventes/factures/${INVOICE_ID}`)

    const checkbox = root.querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Remise 100 % sur la ligne 1"]',
    )
    expect(checkbox).not.toBeNull()
    expect(checkbox?.checked).toBe(false)

    checkbox!.checked = true
    checkbox!.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-montant="total"]')?.textContent).toMatch(/^0\s*FCFA$/),
    )
    expect(checkbox?.checked).toBe(true)

    checkbox!.checked = false
    checkbox!.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-montant="total"]')?.textContent).toMatch(/80\s*000\s*FCFA/),
    )
    expect(forbiddenWordsIn(root)).toEqual([])

    unmount()
  })
})

describe('parcours de vente guidé en 4 étapes', () => {
  it('affiche les 4 étapes et propose « Créer un nouveau patient » dès l’ouverture de « Vente »', async () => {
    stubSalesApi({ permissions: [...CASHIER, 'patient.create'] })
    const { root, unmount } = await openApp('/ventes/factures/nouvelle')

    const text = textOf(root)
    expect(text).toContain('Qui achète')
    expect(text).toContain('Quoi')
    expect(text).toContain('Encaissement')
    expect(text).toContain('Reçu')
    const newPatient = [...root.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Créer un nouveau patient'),
    )
    expect(newPatient?.getAttribute('href')).toBe('/patients/nouveau')
    expect(forbiddenWordsIn(root)).toEqual([])

    unmount()
  })

  it('permet un encaissement partiel à l’émission et affiche le reste à encaisser', async () => {
    const api = stubSalesApi({ permissions: CASHIER })
    let issued = false
    api.on('GET', /^\/api\/v1\/patients\/([^/]+)$/, () => json(200, { data: salesPatient() }))
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ theoretical_cash: 25000 }) }),
    )
    const partialInvoice = {
      ...issuedInvoice(30000),
      payments: [
        {
          id: '01J9ZXK4M2Q8R7S6T5V4W30P01',
          amount: 30000,
          currency: 'XAF',
          method: 'CASH' as const,
          reference: null,
          effective_at: '2026-10-15T09:00:00.000Z',
          status: 'CONFIRMED' as const,
          cash_session_id: SESSION_ID,
          receipt_id: '01J9ZXK4M2Q8R7S6T5V4W30R01',
          receipt_number: 'TEST-REC-2026-000001',
          receipt_kind: 'DEPOSIT' as const,
          reversal_of_payment_id: null,
          retroactive_reason: null,
          recorded_at: '2026-10-15T09:00:00.000Z',
          recorded_by: '01J9ZXK4M2Q8R7S6T5V4W30002',
        },
      ],
    }
    api.on('GET', /^\/api\/v1\/invoices\/([^/]+)$/, () =>
      json(200, { data: issued ? partialInvoice : draftInvoice() }),
    )
    api.on('POST', /^\/api\/v1\/invoices\/([^/]+)\/issue$/, () => {
      issued = true
      return json(200, { data: partialInvoice })
    })

    const { root, unmount } = await openApp(`/ventes/factures/${INVOICE_ID}`)
    await click(buttonByName(root, 'Émettre la facture'))
    await typeInto(root, 'emission-montant-encaisse', '30 000')
    expect(root.querySelector('[data-montant="reste-apres-emission"]')?.textContent).toMatch(
      /50\s*000/,
    )

    await click(dialogButton(root, 'Émettre la facture'))
    await vi.waitFor(() => expect(callsTo(api, 'POST', /issue$/)).toHaveLength(1))

    const [issue] = callsTo(api, 'POST', /issue$/)
    expect(issue?.body?.['initial_payment']).toMatchObject({
      amount: 30000,
      method: 'CASH',
      reference: null,
      cash_session_id: SESSION_ID,
    })
    await vi.waitFor(() => expect(textOf(root)).toContain('Reste à encaisser'))
    expect(textOf(root)).toMatch(/50\s*000/)
    expect(forbiddenWordsIn(root)).toEqual([])

    unmount()
  })
})

describe('vocabulaire unifié et blocs Entrées / Sorties en caisse', () => {
  it('unifie les libellés des mouvements hors vente dans tout le domaine sans mot interdit', () => {
    const expected = {
      EXPENSE: 'Dépense',
      DEPOSIT: 'Entrée d’espèces hors vente',
      WITHDRAWAL: 'Sortie d’espèces hors vente',
      OPENING_CORRECTION: 'Correction d’ouverture',
    }
    expect(MOVEMENT_KIND_LABELS).toEqual(expected)
    expect(CASH_MOVEMENT_LABELS).toEqual(expected)
    for (const kind of ['EXPENSE', 'DEPOSIT', 'WITHDRAWAL', 'OPENING_CORRECTION'] as const) {
      expect(cashMovementLabel(kind)).toBe(expected[kind])
    }
  })

  it('calcule séparément Entrées, Sorties et Espèces attendues (session et jour)', () => {
    const sessionEntry = {
      ...openSession({
        opening_amount: 10000,
        collected_cash: 25000,
        refunded_cash: 2000,
        theoretical_cash: 31000,
      }),
      cashier_name: 'Caisse Fictive',
      closed_by_name: null,
      register_code: 'CAISSE-1',
      register_name: 'Caisse principale',
    }
    const sessionReport: CashSessionReport = {
      session: sessionEntry,
      cash_received: 25000,
      cash_reversed: 0,
      cash_refunded: 2000,
      movements_in: 5000,
      movements_out: 7000,
      other_methods: [{ method: 'MTN_MOMO', count: 1, amount: 15000 }],
      movements: [
        {
          id: '01J9ZXK4M2Q8R7S6T5V4W30M01',
          kind: 'DEPOSIT',
          signed_amount: 5000,
          reason: 'Appoint monnaie',
          occurred_at: '2026-10-15T08:30:00.000Z',
        },
        {
          id: '01J9ZXK4M2Q8R7S6T5V4W30M02',
          kind: 'EXPENSE',
          signed_amount: -3000,
          reason: 'Papier reçu',
          occurred_at: '2026-10-15T08:40:00.000Z',
        },
        {
          id: '01J9ZXK4M2Q8R7S6T5V4W30M03',
          kind: 'WITHDRAWAL',
          signed_amount: -4000,
          reason: 'Versement coffre',
          occurred_at: '2026-10-15T08:50:00.000Z',
        },
      ],
      payments: [],
      journal: [],
      generated_at: '2026-10-15T09:00:00.000Z',
    }
    const s = sessionCashSummary(sessionReport)
    expect(s.cashEntriesTotal).toBe(30000)
    expect(s.cashExitsTotal).toBe(9000)
    expect(s.expectedInDrawer).toBe(31000)
    expect(s.otherMethodsSalesTotal).toBe(15000)

    const dayReport: CashDayReport = {
      date: '2026-10-15',
      scope: 'CLINIC',
      collections: [
        {
          method: 'CASH',
          payments_count: 2,
          payments_amount: 25000,
          reversals_amount: 0,
          refunds_amount: 2000,
          net_amount: 23000,
        },
        {
          method: 'MTN_MOMO',
          payments_count: 1,
          payments_amount: 15000,
          reversals_amount: 0,
          refunds_amount: 0,
          net_amount: 15000,
        },
      ],
      net_total: 38000,
      movements_summary: {
        deposits_total: 5000,
        deposits_count: 1,
        withdrawals_total: 4000,
        withdrawals_count: 1,
        expenses_total: 3000,
        expenses_count: 1,
        expenses_cash_total: 3000,
        expenses_other_total: 0,
        opening_corrections_in: 0,
        opening_corrections_out: 0,
      },
      sessions: [sessionEntry],
      issued: { count: 2, total_gross: 40000 },
      credited: { count: 0, amount_gross: 0 },
      outstanding: { invoices_count: 0, amount_due: 0, refundable_credit: 0 },
      generated_at: '2026-10-15T09:00:00.000Z',
    }
    const d = dayCashSummary(dayReport)
    expect(d.entriesTotal).toBe(45000) // 25 000 + 15 000 + 5 000
    expect(d.exitsTotal).toBe(9000) // 3 000 + 4 000 + 2 000
    expect(d.expectedInOpenDrawers).toBe(31000)
  })
})
