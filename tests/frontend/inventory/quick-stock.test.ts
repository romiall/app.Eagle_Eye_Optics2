import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { StockAvailability } from '@/domain/contracts/generated'
import {
  defaultSupplyReference,
  editableQuantity,
  matchesProductSearch,
  planDirectStockUpdate,
} from '@/domain/inventory/quickStock'

import {
  buttonByName,
  callsTo,
  catalogItem,
  click,
  json,
  openApp,
  resetSales,
  stubSalesApi,
  textOf,
  typeInto,
} from '../billing/support'
import {
  FRAME,
  FRAME_ID,
  LOCATION,
  LOCATION_ID,
  PAGE_META,
  receiptDetail,
  RECEIPT_ID,
  STOCK_MANAGER,
  SUPPLIER,
  SUPPLIER_ID,
} from './support'

// Gestion simplifiée du stock et du catalogue :
// - Règles pures de calcul d'écart cible (sans flottant, protection des réserves) ;
// - Page Stock : articles actifs visibles (désactivés masqués par défaut), approvisionnement rapide en 1 étape
//   et mise à jour directe par quantité cible sur chaque ligne produit ;
// - Page Catalogue : clic sur toute la ligne produit + modification directe du stock depuis la fiche produit.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-11T09:30:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  resetSales()
})

const POSITION_ID = '01J9ZXK4M2Q8R7S6T5V4WP0010'
const INACTIVE_ITEM_ID = '01J9ZXK4M2Q8R7S6T5V4WF0099'
const ZERO_ITEM_ID = '01J9ZXK4M2Q8R7S6T5V4WF0088'

function positionRow(overrides: Partial<StockAvailability> = {}): StockAvailability {
  return {
    stock_position_id: POSITION_ID,
    item_id: FRAME_ID,
    location_id: LOCATION_ID,
    on_hand: '6.000',
    reserved: '2.000',
    offline_allocated: '0.000',
    central_available: '4.000',
    lots: [],
    ...overrides,
  }
}

describe('règles pures de mise à jour directe du stock', () => {
  it('oriente vers le stock initial quand aucune position n’existe, et noop à zéro', () => {
    expect(
      planDirectStockUpdate({
        item: { quantity_integer_only: true, requires_expiry: false },
        position: null,
        lotId: null,
        targetText: '0',
        reason: 'Mise à jour',
      }),
    ).toEqual({ ok: true, action: 'noop' })

    expect(
      planDirectStockUpdate({
        item: { quantity_integer_only: true, requires_expiry: false },
        position: null,
        lotId: null,
        targetText: '12',
        reason: 'Stock initial',
      }),
    ).toEqual({
      ok: true,
      action: 'opening',
      quantity: '12.000',
      reason: 'Stock initial',
      lot: null,
    })
  })

  it('calcule l’écart signé exact et refuse de descendre sous la quantité réservée', () => {
    const plus = planDirectStockUpdate({
      item: { quantity_integer_only: true, requires_expiry: false },
      position: positionRow(),
      lotId: null,
      targetText: '15',
      reason: 'Comptage physique',
    })
    expect(plus.ok).toBe(true)
    if (plus.ok && plus.action === 'adjustment') {
      expect(plus.signedQuantity.canonical()).toBe('9.000')
    }

    const blocked = planDirectStockUpdate({
      item: { quantity_integer_only: true, requires_expiry: false },
      position: positionRow({ on_hand: '6.000', reserved: '6.000', central_available: '0.000' }),
      lotId: null,
      targetText: '4',
      reason: 'Comptage physique',
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.errors.quantity).toContain('Minimum possible : 6')
    }
  })

  it('formate les quantités éditables, les références et la recherche insensible aux accents', () => {
    expect(editableQuantity('10.000')).toBe('10')
    expect(editableQuantity('2.500')).toBe('2.5')
    expect(editableQuantity(null)).toBe('0')
    expect(defaultSupplyReference(new Date('2026-12-11T09:30:45.000Z'))).toBe('APP-20261211-093045')
    expect(
      matchesProductSearch('Ensemble de trois boîtes de sérum physiologique', 'serum boites'),
    ).toBe(true)
    expect(matchesProductSearch('Collyre Correctol (COLLYRE-CORRECTOL)', 'correctol')).toBe(true)
    expect(matchesProductSearch('Monture', 'collyre')).toBe(false)
  })
})

describe('page Stock simplifiée : lignes actives, approvisionnement rapide et mise à jour directe', () => {
  it('masque les articles désactivés par défaut, montre les articles actifs à 0 et permet d’approvisionner en 1 étape', async () => {
    const api = stubSalesApi({ permissions: STOCK_MANAGER })
    const inactiveItem = catalogItem({
      id: INACTIVE_ITEM_ID,
      reference: 'OLD-DEMO',
      name: 'Ancienne monture démo',
      stock_mode: 'STOCKED',
      active: false,
    })
    const zeroItem = catalogItem({
      id: ZERO_ITEM_ID,
      reference: 'SERUM-LOT',
      name: 'Ensemble de trois boîtes de sérum physiologique',
      stock_mode: 'STOCKED',
      active: true,
    })
    api.on('GET', /^\/api\/v1\/catalog$/, () =>
      json(200, { data: [FRAME, zeroItem, inactiveItem], meta: { ...PAGE_META, total: 3 } }),
    )
    api.on('GET', /^\/api\/v1\/stock\/locations$/, () => json(200, { data: [LOCATION] }))
    api.on('GET', /^\/api\/v1\/suppliers$/, () => json(200, { data: [SUPPLIER] }))
    api.on('GET', /^\/api\/v1\/inventory-counts$/, () =>
      json(200, { data: [], meta: { ...PAGE_META, total: 0 } }),
    )
    api.on('GET', /^\/api\/v1\/stock\/availability$/, () =>
      json(200, {
        data: [
          positionRow(),
          positionRow({
            stock_position_id: '01J9ZXK4M2Q8R7S6T5V4WP0099',
            item_id: INACTIVE_ITEM_ID,
            on_hand: '10.000',
            reserved: '0.000',
            central_available: '10.000',
          }),
        ],
        meta: { ...PAGE_META, total: 2 },
      }),
    )
    api.on('POST', /^\/api\/v1\/goods-receipts$/, () => json(201, { data: receiptDetail() }))
    api.on('POST', new RegExp(`^/api/v1/goods-receipts/${RECEIPT_ID}/validate$`), () =>
      json(200, { data: receiptDetail({ status: 'VALIDATED' }) }),
    )

    const { root, unmount } = await openApp('/stock')

    // Les articles actifs (y compris celui à 0) sont visibles ; l'ancien article désactivé est masqué par défaut.
    expect(textOf(root)).toContain('Monture fictive')
    expect(textOf(root)).toContain('Ensemble de trois boîtes de sérum physiologique')
    expect(textOf(root)).not.toContain('Ancienne monture démo')

    // En cliquant « + Approvisionner » sur la ligne Monture fictive : 1 champ quantité -> réception créée et validée !
    await click(root.querySelector('button[aria-label="Approvisionner Monture fictive"]'))
    await typeInto(root, 'action-stock-quantite-entree', '10')
    await click(buttonByName(root, 'Ajouter au stock'))

    const [draftPost] = callsTo(api, 'POST', /^\/api\/v1\/goods-receipts$/)
    expect(draftPost?.body).toMatchObject({
      supplier_id: SUPPLIER_ID,
      location_id: LOCATION_ID,
      lines: [{ item_id: FRAME_ID, quantity: '10.000' }],
    })
    expect(callsTo(api, 'POST', /\/validate$/)).toHaveLength(1)
    expect(textOf(root)).toContain('Approvisionnement enregistré : +10')
    unmount()
  })

  it('permet de mettre à jour directement la quantité d’un produit depuis sa ligne Stock', async () => {
    const api = stubSalesApi({ permissions: STOCK_MANAGER })
    api.on('GET', /^\/api\/v1\/catalog$/, () => json(200, { data: [FRAME], meta: PAGE_META }))
    api.on('GET', /^\/api\/v1\/stock\/locations$/, () => json(200, { data: [LOCATION] }))
    api.on('GET', /^\/api\/v1\/suppliers$/, () => json(200, { data: [SUPPLIER] }))
    api.on('GET', /^\/api\/v1\/inventory-counts$/, () =>
      json(200, { data: [], meta: { ...PAGE_META, total: 0 } }),
    )
    api.on('GET', /^\/api\/v1\/stock\/availability$/, () =>
      json(200, { data: [positionRow()], meta: PAGE_META }),
    )
    api.on('POST', /^\/api\/v1\/stock\/movements$/, () =>
      json(201, {
        data: {
          id: '01J9ZXK4M2Q8R7S6T5V4WM9999',
          item_id: FRAME_ID,
          position_id: POSITION_ID,
          lot_id: null,
          kind: 'ADJUSTMENT',
          signed_quantity: '14.000',
          occurred_at: '2026-12-11T09:30:00.000Z',
          reason: 'Mise à jour manuelle du stock',
          approval_id: '01J9ZXK4M2Q8R7S6T5V4WA9999',
        },
      }),
    )

    const { root, unmount } = await openApp('/stock')
    await click(
      root.querySelector('button[aria-label="Mettre à jour le stock de Monture fictive"]'),
    )
    await typeInto(root, 'action-stock-quantite-cible', '20')
    expect(textOf(root)).toContain('Écart appliqué : +14 (de 6 à 20).')
    await click(buttonByName(root, 'Enregistrer le nouveau stock'))

    const [move] = callsTo(api, 'POST', /^\/api\/v1\/stock\/movements$/)
    expect(move?.body).toMatchObject({
      expected_version: null,
      item_id: FRAME_ID,
      position_id: POSITION_ID,
      kind: 'ADJUSTMENT',
      signed_quantity: '14.000',
    })
    expect(textOf(root)).toContain('Stock de Monture fictive mis à jour : 20 (+14).')
    unmount()
  })

  it('affiche aussi les produits non encore suivis (NONE, MADE_TO_ORDER) et active leur suivi automatiquement au premier approvisionnement', async () => {
    const api = stubSalesApi({ permissions: STOCK_MANAGER })
    const collyreId = '01J9ZXK4M2Q8R7S6T5V4WF0077'
    const lensId = '01J9ZXK4M2Q8R7S6T5V4WF0066'
    const consultId = '01J9ZXK4M2Q8R7S6T5V4WF0055'
    const collyre = catalogItem({
      id: collyreId,
      reference: 'COLLYRE-CORRECTOL',
      name: 'Collyre Correctol',
      category_code: 'OTHER',
      stock_mode: 'NONE',
      active: true,
    })
    const lens = catalogItem({
      id: lensId,
      reference: 'VERRE-SV-BLUE',
      name: 'Verres Simple Vision avec blue',
      category_code: 'LENS',
      unit_code: 'PAIR',
      stock_mode: 'MADE_TO_ORDER',
      active: true,
    })
    const consultation = catalogItem({
      id: consultId,
      reference: 'SRV-CONSULT',
      name: 'Consultation',
      category_code: 'SERVICE',
      unit_code: 'SERVICE',
      stock_mode: 'NONE',
      active: true,
    })
    api.on('GET', /^\/api\/v1\/catalog$/, () =>
      json(200, {
        data: [FRAME, collyre, lens, consultation],
        meta: { ...PAGE_META, total: 4 },
      }),
    )
    api.on('GET', /^\/api\/v1\/stock\/locations$/, () => json(200, { data: [LOCATION] }))
    api.on('GET', /^\/api\/v1\/suppliers$/, () => json(200, { data: [SUPPLIER] }))
    api.on('GET', /^\/api\/v1\/inventory-counts$/, () =>
      json(200, { data: [], meta: { ...PAGE_META, total: 0 } }),
    )
    api.on('GET', /^\/api\/v1\/stock\/availability$/, () =>
      json(200, { data: [positionRow()], meta: PAGE_META }),
    )
    api.on('PATCH', new RegExp(`^/api/v1/catalog/items/${collyreId}$`), () =>
      json(200, { data: { ...collyre, stock_mode: 'STOCKED', version: 2 } }),
    )
    api.on('POST', /^\/api\/v1\/goods-receipts$/, () => json(201, { data: receiptDetail() }))
    api.on('POST', new RegExp(`^/api/v1/goods-receipts/${RECEIPT_ID}/validate$`), () =>
      json(200, { data: receiptDetail({ status: 'VALIDATED' }) }),
    )

    const { root, unmount } = await openApp('/stock')

    // Tous les produits physiques actifs (STOCKED, NONE, MADE_TO_ORDER) apparaissent immédiatement.
    expect(textOf(root)).toContain('Monture fictive')
    expect(textOf(root)).toContain('Collyre Correctol')
    expect(textOf(root)).toContain('Verres Simple Vision avec blue')

    // Rechercher « consultation » permet même de retrouver la prestation si on la cherche explicitement.
    await typeInto(root, 'stock-filtre-disponibilites', 'consultation')
    expect(textOf(root)).toContain('Consultation')
    await typeInto(root, 'stock-filtre-disponibilites', '')

    // Approvisionner Collyre Correctol active automatiquement stock_mode: STOCKED puis crée/valide la réception.
    await click(root.querySelector('button[aria-label="Approvisionner Collyre Correctol"]'))
    await typeInto(root, 'action-stock-quantite-entree', '15')
    await click(buttonByName(root, 'Ajouter au stock'))

    const [patchItem] = callsTo(api, 'PATCH', new RegExp(`/catalog/items/${collyreId}$`))
    expect(patchItem?.body).toMatchObject({ stock_mode: 'STOCKED', expected_version: 1 })
    const [draftPost] = callsTo(api, 'POST', /^\/api\/v1\/goods-receipts$/)
    expect(draftPost?.body).toMatchObject({
      lines: [{ item_id: collyreId, quantity: '15.000' }],
    })
    expect(callsTo(api, 'POST', /\/validate$/)).toHaveLength(1)
    expect(textOf(root)).toContain('Approvisionnement enregistré : +15')
    unmount()
  })
})

describe('catalogue produits : ligne cliquable et stock modifiable directement', () => {
  it('ouvre la fiche au clic sur la ligne et met à jour le stock directement depuis la fiche', async () => {
    const api = stubSalesApi({ permissions: STOCK_MANAGER })
    api.on('GET', /^\/api\/v1\/catalog$/, () => json(200, { data: [FRAME], meta: PAGE_META }))
    api.on('GET', /^\/api\/v1\/tax-rules$/, () => json(200, { data: [] }))
    api.on('GET', /^\/api\/v1\/stock\/locations$/, () => json(200, { data: [LOCATION] }))
    api.on('GET', /^\/api\/v1\/stock\/availability$/, () =>
      json(200, { data: [positionRow()], meta: PAGE_META }),
    )
    api.on('POST', /^\/api\/v1\/stock\/movements$/, () =>
      json(201, {
        data: {
          id: '01J9ZXK4M2Q8R7S6T5V4WM8888',
          item_id: FRAME_ID,
          position_id: POSITION_ID,
          lot_id: null,
          kind: 'ADJUSTMENT',
          signed_quantity: '4.000',
          occurred_at: '2026-12-11T09:30:00.000Z',
          reason: 'Mise à jour du stock depuis le catalogue',
          approval_id: '01J9ZXK4M2Q8R7S6T5V4WA8888',
        },
      }),
    )

    const { root, unmount } = await openApp('/ventes/catalogue')
    expect(textOf(root)).toContain('En stock : 4')

    // Clic direct sur la ligne entière du produit.
    await click(root.querySelector('button[aria-label="Modifier Monture fictive"]'))
    const stockInput = root.querySelector<HTMLInputElement>(`#article-${FRAME_ID}-stockQuantity`)
    expect(stockInput?.value).toBe('6')

    await typeInto(root, `article-${FRAME_ID}-stockQuantity`, '10')
    expect(textOf(root)).toContain('Écart appliqué au stock : +4 (de 6 à 10).')
    await click(buttonByName(root, 'Enregistrer l’article'))

    // Comme seul le stock a changé, aucun PATCH catalogue inutile n'est envoyé, seulement le mouvement de stock.
    expect(callsTo(api, 'PATCH', /catalog\/items/)).toHaveLength(0)
    const [move] = callsTo(api, 'POST', /^\/api\/v1\/stock\/movements$/)
    expect(move?.body).toMatchObject({
      item_id: FRAME_ID,
      position_id: POSITION_ID,
      kind: 'ADJUSTMENT',
      signed_quantity: '4.000',
    })
    expect(textOf(root)).toContain('Article FR-001 enregistré et stock mis à jour sur le serveur.')
    unmount()
  })
})
