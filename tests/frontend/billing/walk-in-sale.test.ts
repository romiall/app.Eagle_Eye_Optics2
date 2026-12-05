import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { patientRows } from '@/documents/templates/financial/shared'
import { foldLocalInvoices } from '@/domain/billing/localInvoices'
import type { Invoice } from '@/domain/contracts/generated'

import {
  buttonByName,
  callsTo,
  CASHIER,
  catalogItem,
  click,
  forbiddenWordsIn,
  INVOICE_ID,
  issuedInvoice,
  json,
  openApp,
  openSession,
  resetSales,
  settle,
  stubSalesApi,
  textOf,
  typeInto,
} from './support'

// Ventes aux clients ponctuels (Lot 2) : séparation stricte des dossiers patients,
// 2 radios exclusifs Patient / Client ponctuel, suggestion sur recherche vide, panier multi-articles,
// téléphone facultatif, PDF sans numéro de dossier, repli hors ligne. Données FICTIVES.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-15T09:00:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  resetSales()
})

describe('clients ponctuels (hors fichier patients)', () => {
  it('propose 2 radios exclusifs et bascule sur « Client ponctuel » depuis une recherche patient vide', async () => {
    const api = stubSalesApi({ permissions: [...CASHIER, 'patient.create'] })
    api.on('GET', /^\/api\/v1\/patients$/, () =>
      json(200, { data: [], meta: { current_page: 1, last_page: 1, per_page: 25, total: 0 } }),
    )
    const { root, unmount } = await openApp('/ventes/factures/nouvelle')

    const radios = [
      ...root.querySelectorAll<HTMLInputElement>('input[type="radio"][name="type-acheteur"]'),
    ]
    expect(radios).toHaveLength(2)
    expect(radios[0]?.value).toBe('patient')
    expect(radios[0]?.checked).toBe(true)
    expect(radios[1]?.value).toBe('walk_in')
    expect(radios[1]?.checked).toBe(false)

    // Recherche patient sans résultat → proposition de passer en client ponctuel.
    await typeInto(root, 'facture-patient', 'Client Inconnu')
    await vi.waitFor(() => expect(textOf(root)).toContain('Vendre en client ponctuel'))
    await click(buttonByName(root, 'Vendre en client ponctuel'))
    await settle()

    expect(radios[1]?.checked).toBe(true)
    const nameInput = root.querySelector<HTMLInputElement>('#facture-client-ponctuel-nom')
    expect(nameInput?.value).toBe('Client Inconnu')
    expect(forbiddenWordsIn(root)).toEqual([])
    unmount()
  })

  it('enregistre un brouillon multi-articles pour un client ponctuel sans téléphone ni patient_id', async () => {
    const api = stubSalesApi({ permissions: CASHIER })
    const itemA = catalogItem({
      id: '01J9ZXK4M2Q8R7S6T5V4W30C11',
      reference: 'LING-1',
      name: 'Lingettes fictives',
      sale_price: 2000,
    })
    const itemB = catalogItem({
      id: '01J9ZXK4M2Q8R7S6T5V4W30C12',
      reference: 'SER-1',
      name: 'Sérum fictif',
      sale_price: 1000,
    })
    api.on('GET', /^\/api\/v1\/catalog$/, () =>
      json(200, {
        data: [itemA, itemB],
        meta: { current_page: 1, last_page: 1, per_page: 25, total: 2 },
      }),
    )
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ theoretical_cash: 15000 }) }),
    )
    let savedWalkIn: Invoice | null = null
    api.on('POST', /^\/api\/v1\/invoices$/, (req) => {
      savedWalkIn = {
        ...issuedInvoice(0),
        id: String(req.body?.['invoice_id']),
        patient_id: null,
        walk_in_customer_name: String(req.body?.['walk_in_customer_name'] ?? ''),
        walk_in_customer_phone:
          typeof req.body?.['walk_in_customer_phone'] === 'string'
            ? req.body['walk_in_customer_phone']
            : null,
        number: null,
        status: 'DRAFT',
        issued_at: null,
        issued_by: null,
        issued_by_name: null,
        ledger_version: null,
        total_gross: 3000,
        patient_snapshot: null,
        clinic_snapshot: null,
        tax_snapshot: null,
        payments: [],
      }
      return json(201, { data: savedWalkIn })
    })
    api.on('GET', /^\/api\/v1\/invoices\/([^/]+)$/, () => json(200, { data: savedWalkIn }))

    const { root, unmount } = await openApp('/ventes/factures/nouvelle')

    const walkInRadio = root.querySelector<HTMLInputElement>(
      'input[type="radio"][name="type-acheteur"][value="walk_in"]',
    )
    walkInRadio!.checked = true
    walkInRadio!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    await typeInto(root, 'facture-client-ponctuel-nom', 'Client Comptoir Fictif')

    // Ajout de deux articles du catalogue.
    await typeInto(root, 'facture-catalogue', 'fi')
    await vi.waitFor(() =>
      expect(root.querySelectorAll<HTMLElement>('[role="option"]').length).toBe(2),
    )
    const options = [...root.querySelectorAll<HTMLElement>('[role="option"]')]
    await click(options[0] ?? null)
    await settle()

    await typeInto(root, 'facture-catalogue', 'fi')
    await vi.waitFor(() =>
      expect(root.querySelectorAll<HTMLElement>('[role="option"]').length).toBe(2),
    )
    const options2 = [...root.querySelectorAll<HTMLElement>('[role="option"]')]
    await click(options2[1] ?? null)
    await settle()

    await click(buttonByName(root, 'Enregistrer le brouillon'))
    await settle()

    const posts = callsTo(api, 'POST', /^\/api\/v1\/invoices$/)
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toMatchObject({
      patient_id: null,
      walk_in_customer_name: 'Client Comptoir Fictif',
      walk_in_customer_phone: null,
      visit_id: null,
    })
    expect((posts[0]?.body?.['lines'] as unknown[]).length).toBe(2)
    expect(forbiddenWordsIn(root)).toEqual([])
    unmount()
  })

  it('affiche une facture émise de client ponctuel sans lien dossier et formate le PDF sans numéro de dossier', async () => {
    const api = stubSalesApi({ permissions: CASHIER })
    api.on('GET', /^\/api\/v1\/cash-sessions\/current$/, () =>
      json(200, { data: openSession({ theoretical_cash: 20000 }) }),
    )
    const walkInIssued: Invoice = {
      ...issuedInvoice(3000),
      id: INVOICE_ID,
      patient_id: null,
      walk_in_customer_name: 'Cliente Passage Fictive',
      walk_in_customer_phone: '699 00 11 22',
      patient_snapshot: {
        patient_id: null,
        record_number: null,
        last_name: 'Cliente Passage Fictive',
        first_names: null,
        walk_in: true,
        phone: '699 00 11 22',
      },
    }
    api.on('GET', /^\/api\/v1\/invoices\/([^/]+)$/, () => json(200, { data: walkInIssued }))

    const { root, unmount } = await openApp(`/ventes/factures/${INVOICE_ID}`)
    await settle()

    const text = textOf(root)
    expect(text).toContain('Client ponctuel')
    expect(text).toContain('Cliente Passage Fictive')
    expect(text).toContain('699 00 11 22')
    expect(root.querySelector('a[href*="/patients/"]')).toBeNull()
    expect(forbiddenWordsIn(root)).toEqual([])

    const pdfRows = patientRows({
      patientId: null,
      recordNumber: null,
      lastName: 'Cliente Passage Fictive',
      firstNames: null,
      walkIn: true,
      phone: '699 00 11 22',
    })
    expect(pdfRows).toEqual([
      { label: 'Client ponctuel', value: 'Cliente Passage Fictive' },
      { label: 'Téléphone', value: '699 00 11 22' },
    ])
    unmount()
  })

  it('reconstruit une facture client ponctuel dans le journal hors ligne sans lookup patient', () => {
    const folded = foldLocalInvoices(
      [
        {
          fact: {
            commandId: '01J9ZXK4M2Q8R7S6T5V4W30CMD',
            commandName: 'CreateInvoiceDraft',
            entityId: INVOICE_ID,
            recordedAt: '2026-10-15T09:00:00.000Z',
            number: null,
            payload: {
              invoice_id: INVOICE_ID,
              patient_id: null,
              walk_in_customer_name: 'Client Local Fictif',
              walk_in_customer_phone: null,
              visit_id: null,
              due_date: null,
              lines: [
                {
                  line_id: '01J9ZXK4M2Q8R7S6T5V4W30L01',
                  position: 1,
                  catalog_item_id: null,
                  description: 'Lingettes',
                  quantity: '1.000',
                  unit_price_gross: 2000,
                  discount_gross: 0,
                  prescription_id: null,
                },
              ],
            },
          },
          state: 'pending',
        },
      ],
      {
        catalog: null,
        patient: () => null,
        clinic: null,
        issuer: { userId: '01J9ZXK4M2Q8R7S6T5V4W30002', displayName: 'Caisse' },
      },
    )
    const entry = folded.get(INVOICE_ID)
    expect(entry?.invoice.patient_id).toBeNull()
    expect(entry?.invoice.walk_in_customer_name).toBe('Client Local Fictif')
    expect(entry?.invoice.total_gross).toBe(2000)
  })
})
