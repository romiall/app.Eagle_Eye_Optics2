import { flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createMemoryHistory } from 'vue-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createEeoApp } from '@/app/bootstrap'
import type { NavigationCatalog } from '@/app/navigation'
import { resetCashDrawerState } from '@/app/services/cashDrawerState'
import { resetNetworkForTests } from '@/app/network'
import { resetSessionForTests } from '@/app/session'

import { meResponse } from './server'

/**
 * Bandeau « Aujourd’hui » de l'accueil (`TodaySummary` / `TodayFigures`) :
 *  - la tuile d’alertes de stock bas s'affiche seulement si `stock.read` est présent ET que le
 *    module `stock` est ouvert (sans tuile « Alertes péremption » sur l'accueil) ;
 *  - la tuile « Montant en caisse » s'affiche en 3e position de la première ligne avec le solde
 *    réel du tiroir espèces, et n'invente jamais zéro en cas d'échec.
 */
const TEST_CATALOG: NavigationCatalog = {
  modules: [
    {
      id: 'stock',
      label: 'Stock',
      path: '/stock',
      permissions: ['stock.read'],
      deliveredBy: 'I00',
      delivered: true,
      mobileShortcut: false,
    },
    {
      id: 'today',
      label: 'Aujourd’hui',
      path: '/aujourdhui',
      permissions: ['visit.register', 'agenda.read'],
      deliveredBy: 'P03',
      delivered: true,
      mobileShortcut: false,
    },
    {
      id: 'cash',
      label: 'Caisse',
      path: '/ventes/caisse',
      module: 'sales',
      permissions: ['cash.own_session', 'cash.manage'],
      deliveredBy: 'B05',
      delivered: true,
      mobileShortcut: false,
    },
  ],
  homeActions: [],
}

const Screen = (title: string) => defineComponent({ render: () => h('h1', title) })

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function openHomeWithAlerts(options: {
  permissions: string[]
  enabledModules: string[]
  lowTotal?: number
  failAlerts?: boolean
  drawerCash?: number | null
  failDrawer?: boolean
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const rawUrl =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsed = new URL(rawUrl, 'http://localhost')

    if (parsed.pathname === '/api/v1/auth/me') {
      return json(200, meResponse(options.permissions, 'Gérante Fictive', options.enabledModules))
    }

    if (parsed.pathname === '/api/v1/today/queue') {
      return json(200, { data: [], meta: {} })
    }

    if (parsed.pathname === '/api/v1/cash-sessions/current') {
      if (options.failDrawer) {
        return json(503, {
          error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Serveur indisponible' },
        })
      }
      return json(200, {
        data:
          options.drawerCash === undefined || options.drawerCash === null
            ? null
            : {
                id: '01J9ZXK4M2Q8R7S6T5V4W3002Y',
                cash_register_id: '01J9ZXK4M2Q8R7S6T5V4W3003R',
                cashier_id: '01J9ZXK4M2Q8R7S6T5V4W30002',
                opened_at: '2026-10-15T07:00:00.000Z',
                opening_amount: 10000,
                closed_at: null,
                counted_amount: null,
                expected_amount: null,
                variance: null,
                variance_reason: null,
                closed_by: null,
                collected_cash: Math.max(0, options.drawerCash - 10000),
                refunded_cash: 0,
                theoretical_cash: options.drawerCash,
              },
        last_closed_session: null,
      })
    }

    if (parsed.pathname === '/api/v1/reports/cash-day') {
      return json(200, {
        data: {
          date: '2026-10-15',
          scope: 'OWN',
          collections: [],
          net_total: 0,
          sessions: [],
          issued: null,
          credited: null,
          outstanding: null,
          generated_at: '2026-10-15T09:00:00.000Z',
        },
      })
    }

    if (parsed.pathname === '/api/v1/stock/alerts') {
      if (options.failAlerts) {
        return json(503, {
          error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Serveur indisponible' },
        })
      }
      const total = options.lowTotal ?? 0
      return json(200, {
        data: [],
        meta: { current_page: 1, last_page: 1, per_page: 25, total },
      })
    }

    return json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'Route inattendue' } })
  })

  vi.stubGlobal('fetch', fetchMock)

  const { app, router } = createEeoApp(createMemoryHistory(), { navigation: TEST_CATALOG })
  router.addRoute({
    path: '/stock',
    name: 'stock',
    component: Screen('Stock'),
    meta: { module: 'stock', permissions: ['stock.read'] },
  })
  router.addRoute({
    path: '/stock/alertes',
    name: 'stock-alerts',
    component: Screen('Alertes et seuils de stock'),
    meta: { module: 'stock', permissions: ['stock.read'] },
  })
  router.addRoute({
    path: '/aujourdhui',
    name: 'aujourdhui',
    component: Screen('Aujourd’hui'),
    meta: { module: 'today', permissions: ['visit.register', 'agenda.read'] },
  })
  router.addRoute({
    path: '/ventes/caisse',
    name: 'caisse',
    component: Screen('Caisse'),
    meta: { module: 'sales', permissions: ['cash.own_session', 'cash.manage'] },
  })
  router.addRoute({
    path: '/ventes/caisse/jour',
    name: 'caisse-du-jour',
    component: Screen('Caisse du jour'),
    meta: { module: 'sales', permissions: ['cash.own_session', 'finance.global.read'] },
  })

  await router.push('/')
  await router.isReady()
  const root = document.createElement('div')
  document.body.append(root)
  app.mount(root)
  await flushPromises()
  return { root, router, fetchMock, unmount: () => app.unmount() }
}

afterEach(() => {
  resetCashDrawerState()
  resetSessionForTests()
  resetNetworkForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('tuiles d’alerte de stock sur l’accueil (EE026)', () => {
  it('masque les tuiles et ne lit pas /stock/alerts si le module stock est fermé ou sans droit', async () => {
    const closed = await openHomeWithAlerts({
      permissions: ['stock.read'],
      enabledModules: ['today'],
    })
    expect(closed.root.textContent).not.toContain('Alertes stock bas')
    expect(
      closed.fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/v1/stock/alerts')),
    ).toHaveLength(0)
    closed.unmount()

    resetSessionForTests()
    const forbidden = await openHomeWithAlerts({
      permissions: ['patient.read'],
      enabledModules: ['stock'],
    })
    expect(forbidden.root.textContent).not.toContain('Alertes stock bas')
    expect(
      forbidden.fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/v1/stock/alerts')),
    ).toHaveLength(0)
    forbidden.unmount()
  })

  it('affiche les alertes stock bas sans carte péremption et place « Montant en caisse » en 3e position de la 1re ligne', async () => {
    const { root, router, fetchMock, unmount } = await openHomeWithAlerts({
      permissions: ['visit.register', 'cash.own_session', 'stock.read'],
      enabledModules: ['today', 'sales', 'stock'],
      lowTotal: 3,
      drawerCash: 47500,
    })

    await vi.waitFor(() => expect(root.textContent ?? '').toMatch(/47\s*500\s*FCFA/))

    const text = root.textContent ?? ''
    expect(text).toContain('Alertes stock bas')
    expect(text).toContain('3')
    expect(text).not.toContain('Alertes péremption')

    const row1Labels = [...root.querySelectorAll('[data-accueil-ligne="1"] dt')].map((dt) =>
      dt.textContent?.trim(),
    )
    expect(row1Labels).toEqual([
      'Patients en attente',
      'En consultation',
      'Montant en caisse',
      'Visites terminées',
    ])

    const alertLinks = [...root.querySelectorAll('a')].filter(
      (a) => a.getAttribute('href') === '/stock/alertes',
    )
    expect(alertLinks).toHaveLength(1)

    const refreshButton = [...root.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Actualiser les chiffres'),
    )
    expect(refreshButton).toBeDefined()
    refreshButton?.click()
    await flushPromises()

    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/v1/stock/alerts')).length,
    ).toBe(2)
    expect(router.currentRoute.value.path).toBe('/')
    unmount()
  })

  it('n’invente jamais zéro lorsque la lecture des alertes échoue', async () => {
    const { root, unmount } = await openHomeWithAlerts({
      permissions: ['stock.read'],
      enabledModules: ['stock'],
      failAlerts: true,
    })

    const text = root.textContent ?? ''
    expect(text).toContain('Alertes stock bas')
    expect(text).not.toContain('Alertes péremption')
    expect(text).toContain('—')
    expect(text).toContain('Serveur indisponible pour l’instant')
    unmount()
  })
})
