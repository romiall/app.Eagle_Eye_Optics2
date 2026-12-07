import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buttonByName,
  callsTo,
  CASHIER,
  click,
  forbiddenWordsIn,
  json,
  MANAGER,
  openApp,
  openSession,
  REGISTER_ID,
  REGISTERS,
  resetSales,
  SESSION_ID,
  stubSalesApi,
  textOf,
  typeInto,
} from './support'

const LAST_CLOSED_YESTERDAY = {
  id: '01J9ZXK4M2Q8R7S6T5V4W30999',
  cash_register_id: REGISTER_ID,
  counted_amount: 28500,
  closed_at: '2026-10-14T16:45:00.000Z',
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  resetSales()
})

describe('routine quotidienne de caisse (matin ≥ 07h00, veille non clôturée, soir ≥ 16h30)', () => {
  it('à partir de 07h00, rappelle la dernière clôture de la veille et ouvre en un clic sur confirmation', async () => {
    // 07h15 à Africa/Douala (UTC+1) = 06h15 UTC.
    vi.setSystemTime(new Date('2026-10-15T06:15:00.000Z'))
    const api = stubSalesApi({ permissions: CASHIER })
    let currentSession: ReturnType<typeof openSession> | null = null
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: currentSession,
        last_closed_session: LAST_CLOSED_YESTERDAY,
      }),
    )
    api.on('POST', /^\/api\/v1\/cash-sessions$/, ({ body }) => {
      const payload = body as { cash_session_id: string; opening_amount: number }
      currentSession = openSession({
        id: payload.cash_session_id,
        opening_amount: payload.opening_amount,
        theoretical_cash: payload.opening_amount,
        opened_at: '2026-10-15T06:15:00.000Z',
      })
      return json(201, { data: currentSession })
    })

    const { root, unmount } = await openApp('/ventes/factures')

    const dialog = root.querySelector<HTMLDialogElement>('[data-caisse-routine="modale"]')
    await vi.waitFor(() => expect(dialog?.hasAttribute('open')).toBe(true))
    expect(textOf(dialog!)).toContain('Ouvrir la caisse du jour')
    expect(textOf(dialog!)).toMatch(/28\s*500\s*FCFA/)
    expect(forbiddenWordsIn(dialog!)).toEqual([])

    const confirmBtn = buttonByName(dialog!, /Confirmer 28\s*500\s*FCFA et ouvrir la caisse/)
    await click(confirmBtn)

    await vi.waitFor(() => expect(dialog?.hasAttribute('open')).toBe(false))
    const openCalls = callsTo(api, 'POST', /^\/api\/v1\/cash-sessions$/)
    expect(openCalls).toHaveLength(1)
    expect(openCalls[0]?.body).toMatchObject({
      cash_register_id: REGISTER_ID,
      opening_amount: 28500,
    })

    unmount()
  })

  it('permet d’ajuster le montant du fond de caisse le matin avant d’ouvrir', async () => {
    vi.setSystemTime(new Date('2026-10-15T07:00:00.000Z')) // 08h00 Douala
    const api = stubSalesApi({ permissions: CASHIER })
    let currentSession: ReturnType<typeof openSession> | null = null
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: currentSession,
        last_closed_session: LAST_CLOSED_YESTERDAY,
      }),
    )
    api.on('POST', /^\/api\/v1\/cash-sessions$/, ({ body }) => {
      const payload = body as { cash_session_id: string; opening_amount: number }
      currentSession = openSession({
        id: payload.cash_session_id,
        opening_amount: payload.opening_amount,
        theoretical_cash: payload.opening_amount,
        opened_at: '2026-10-15T07:00:00.000Z',
      })
      return json(201, { data: currentSession })
    })

    const { root, unmount } = await openApp('/ventes/factures')
    const dialog = root.querySelector<HTMLDialogElement>('[data-caisse-routine="modale"]')
    await vi.waitFor(() => expect(dialog?.hasAttribute('open')).toBe(true))

    await click(buttonByName(dialog!, 'Ajuster le montant'))
    await typeInto(dialog!, 'ouverture-matin-montant', '30000')
    await click(buttonByName(dialog!, 'Confirmer le montant ajusté et ouvrir la caisse'))

    await vi.waitFor(() => expect(dialog?.hasAttribute('open')).toBe(false))
    const openCalls = callsTo(api, 'POST', /^\/api\/v1\/cash-sessions$/)
    expect(openCalls).toHaveLength(1)
    expect(openCalls[0]?.body).toMatchObject({ opening_amount: 30000 })

    unmount()
  })

  it('ne bloque pas avant 07h00 ni après une clôture déjà faite aujourd’hui', async () => {
    // 06h45 Douala = 05h45 UTC -> pas encore 07h00.
    vi.setSystemTime(new Date('2026-10-15T05:45:00.000Z'))
    const api = stubSalesApi({ permissions: CASHIER })
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: null,
        last_closed_session: LAST_CLOSED_YESTERDAY,
      }),
    )
    const first = await openApp('/ventes/factures')
    await vi.waitFor(() => expect(textOf(first.root)).toContain('Session de caisse fermée'))
    expect(first.root.querySelector('[data-caisse-routine="modale"]')?.hasAttribute('open')).toBe(
      false,
    )
    first.unmount()

    // 17h30 Douala après clôture d’une session ouverte le jour même -> ne redemande pas d’ouvrir pour aujourd’hui.
    resetSales()
    vi.setSystemTime(new Date('2026-10-15T16:30:00.000Z'))
    const apiSameDay = stubSalesApi({ permissions: CASHIER })
    apiSameDay.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: null,
        last_closed_session: {
          ...LAST_CLOSED_YESTERDAY,
          opened_at: '2026-10-15T07:05:00.000Z',
          closed_at: '2026-10-15T16:10:00.000Z',
        },
      }),
    )
    const second = await openApp('/ventes/factures')
    await vi.waitFor(() => expect(textOf(second.root)).toContain('Session de caisse fermée'))
    expect(second.root.querySelector('[data-caisse-routine="modale"]')?.hasAttribute('open')).toBe(
      false,
    )
    second.unmount()

    // 08h30 Douala juste après clôture tardive ce matin d’une ancienne session ouverte un jour précédent -> demande bien d’ouvrir la journée d’aujourd’hui.
    resetSales()
    vi.setSystemTime(new Date('2026-10-15T07:30:00.000Z'))
    const apiLateClose = stubSalesApi({ permissions: CASHIER })
    apiLateClose.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: null,
        last_closed_session: {
          ...LAST_CLOSED_YESTERDAY,
          counted_amount: 0,
          opened_at: '2026-10-01T08:00:00.000Z',
          closed_at: '2026-10-15T07:25:00.000Z',
        },
      }),
    )
    const third = await openApp('/ventes/factures')
    const lateDialog = third.root.querySelector<HTMLDialogElement>('[data-caisse-routine="modale"]')
    await vi.waitFor(() => expect(lateDialog?.hasAttribute('open')).toBe(true))
    expect(textOf(lateDialog!)).toContain('Ouvrir la caisse du jour')
    expect(textOf(lateDialog!)).toMatch(/0\s*FCFA/)
    third.unmount()
  })

  it('signale une session de la veille restée ouverte et guide vers la clôture sans bloquer la page Caisse', async () => {
    vi.setSystemTime(new Date('2026-10-15T07:30:00.000Z')) // 08h30 Douala
    const api = stubSalesApi({ permissions: CASHIER })
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: openSession({
          opened_at: '2026-10-14T08:00:00.000Z',
          theoretical_cash: 42000,
        }),
        last_closed_session: null,
      }),
    )

    // Hors page Caisse : modale de rappel vers la clôture.
    const onInvoices = await openApp('/ventes/factures')
    const dialog = onInvoices.root.querySelector<HTMLDialogElement>(
      '[data-caisse-routine="modale"]',
    )
    await vi.waitFor(() => expect(dialog?.hasAttribute('open')).toBe(true))
    expect(textOf(dialog!)).toContain('Clôturer la caisse d’une journée précédente')
    onInvoices.unmount()

    // Sur la page Caisse : bandeau intégré et aucune modale bloquante.
    resetSales()
    const apiCash = stubSalesApi({ permissions: CASHIER })
    apiCash.on('GET', /^\/api\/v1\/cash-registers$/, () => json(200, { data: REGISTERS }))
    apiCash.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: openSession({
          opened_at: '2026-10-14T08:00:00.000Z',
          theoretical_cash: 42000,
        }),
        last_closed_session: null,
      }),
    )
    const onCash = await openApp('/ventes/caisse')
    await vi.waitFor(() =>
      expect(onCash.root.querySelector('[data-caisse-routine="veille"]')).not.toBeNull(),
    )
    expect(onCash.root.querySelector('[data-caisse-routine="modale"]')?.hasAttribute('open')).toBe(
      false,
    )
    expect(forbiddenWordsIn(onCash.root)).toEqual([])
    onCash.unmount()
  })

  it('à partir de 16h30, affiche le rappel incitatif de fin de journée et les raccourcis Approvisionnement / Dépôt fin de journée', async () => {
    // 16h45 à Africa/Douala (UTC+1) = 15h45 UTC.
    vi.setSystemTime(new Date('2026-10-15T15:45:00.000Z'))
    const api = stubSalesApi({ permissions: MANAGER })
    api.on('GET', /^\/api\/v1\/cash-registers$/, () => json(200, { data: REGISTERS }))
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, {
        data: openSession({
          id: SESSION_ID,
          opened_at: '2026-10-15T07:05:00.000Z',
          theoretical_cash: 95000,
        }),
        last_closed_session: LAST_CLOSED_YESTERDAY,
      }),
    )
    api.on('GET', /^\/api\/v1\/cash-sessions\/[^/]+\/movements$/, () =>
      json(200, { data: { movements: [], variance_review: null } }),
    )

    const { root, unmount } = await openApp('/ventes/caisse')

    const eveningBanner = await vi.waitFor(() => {
      const el = root.querySelector('[data-caisse-routine="soir"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(textOf(eveningBanner)).toContain('Fin de journée')
    expect(textOf(eveningBanner)).toContain('continuer à encaisser')
    expect(forbiddenWordsIn(root)).toEqual([])

    // Clic sur « Enregistrer un dépôt fin de journée » pré-remplit le motif et sélectionne Sortie hors vente.
    await click(buttonByName(eveningBanner, 'Enregistrer un dépôt fin de journée'))
    const motif = root.querySelector<HTMLTextAreaElement>('#mouvement-motif')
    expect(motif?.value).toBe('Dépôt fin de journée')

    // Clic sur « Approvisionnement » bascule vers Entrée hors vente et pré-remplit le motif.
    await click(buttonByName(root, 'Approvisionnement'))
    expect(motif?.value).toBe('Approvisionnement de caisse')

    unmount()
  })
})
