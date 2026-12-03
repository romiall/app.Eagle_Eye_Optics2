import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgendaConfiguration, Appointment, ContactTask } from '@/domain/contracts/generated'

import { typeDate } from '../patients/support'
import {
  apiError,
  buttonByName,
  callsTo,
  choose,
  click,
  field,
  json,
  openApp,
  resetEverything,
  settle,
  stubSettingsApi,
  textOf,
  type,
} from '../settings/support'

/**
 * Écrans de l'agenda (S01) et des patients à rappeler (S02) contre un serveur simulé : rendez-vous confirmé seulement
 * à la réponse du serveur, créneau pris entre-temps dit et relu, annulation motivée avec la version, droits (aucune
 * action sans agenda.write), module fermé, tentative de contact enregistrée avec la version, aucun envoi annoncé.
 * Données fictives.
 */
const RESOURCE = '01J9ZXK4M2Q8R7S6T5V4W30R01'
const SERVICE = '01J9ZXK4M2Q8R7S6T5V4W30S01'
const PATIENT = '01J9ZXK4M2Q8R7S6T5V4W30P01'
const APPOINTMENT = '01J9ZXK4M2Q8R7S6T5V4W30A01'
const TASK = '01J9ZXK4M2Q8R7S6T5V4W30T01'

const RECEPTION = ['patient.read', 'visit.register', 'agenda.read', 'agenda.write']
const CASHIER = ['patient.read', 'agenda.read', 'invoice.read']

function configuration(): AgendaConfiguration {
  return {
    resources: [
      {
        id: RESOURCE,
        name: 'Salle fictive',
        professional_user_id: null,
        professional_name: null,
        active: true,
        slot_duration_minutes: 15,
        version: 1,
        opening_hours: [
          {
            id: '01J9ZXK4M2Q8R7S6T5V4W30H01',
            weekday: 5,
            opens_at: '08:00',
            closes_at: '12:00',
            valid_from: null,
            valid_to: null,
          },
        ],
      },
    ],
    services: [
      {
        id: SERVICE,
        name: 'Prestation fictive',
        duration_minutes: 30,
        active: true,
        public_booking: false,
        version: 1,
      },
    ],
    exceptions: [],
  }
}

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: APPOINTMENT,
    patient_id: PATIENT,
    patient: {
      id: PATIENT,
      record_number: 'EE-2026-0001',
      last_name: 'PATIENT FICTIF',
      first_names: 'Test',
    },
    prospect_contact_id: null,
    follow_up_id: null,
    resource_id: RESOURCE,
    resource_name: 'Salle fictive',
    service_id: SERVICE,
    service_name: 'Prestation fictive',
    starts_at: '2026-10-23T07:00:00.000Z',
    ends_at: '2026-10-23T07:30:00.000Z',
    status: 'CONFIRMED',
    source: 'INTERNAL',
    administrative_reason: null,
    cancel_reason: null,
    visit_id: null,
    version: 1,
    ...overrides,
  }
}

function task(overrides: Partial<ContactTask> = {}): ContactTask {
  return {
    id: TASK,
    patient_id: PATIENT,
    patient: {
      id: PATIENT,
      record_number: 'EE-2026-0001',
      last_name: 'PATIENT FICTIF',
      first_names: 'Test',
    },
    prospect_contact_id: null,
    follow_up_id: '01J9ZXK4M2Q8R7S6T5V4W30F01',
    appointment_id: null,
    invoice_id: null,
    source_type: 'FOLLOW_UP',
    source_date: '2026-10-22',
    source_starts_at: null,
    due_at: '2026-10-21T23:00:00.000Z',
    channel: 'CALL',
    status: 'PENDING',
    next_attempt_at: null,
    assigned_to: null,
    administrative_notes: null,
    attempts: [],
    version: 1,
    ...overrides,
  }
}

/** Bouton dont le nom accessible (aria-label) correspond : le texte visible est plus court (« Annuler »). */
function buttonByLabel(root: ParentNode, name: RegExp): HTMLButtonElement | null {
  return (
    ([...root.querySelectorAll('button')].find((button) =>
      name.test(button.getAttribute('aria-label') ?? ''),
    ) as HTMLButtonElement | undefined) ?? null
  )
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-23T06:00:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetEverything()
})

describe('agenda', () => {
  it('liste les rendez-vous du jour et annule avec un motif et la version', async () => {
    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment()] }),
        'POST /api/v1/appointments/:id/cancel': () =>
          json(200, {
            data: appointment({
              status: 'CANCELLED',
              cancel_reason: 'Patient indisponible',
              version: 2,
            }),
          }),
      },
    })
    const { root, unmount } = await openApp('/agenda')
    await settle()

    expect(textOf(root)).toContain('PATIENT FICTIF')
    expect(textOf(root)).toContain('Confirmé')
    await click(buttonByLabel(root, /Annuler le rendez-vous de/))
    await type(root, 'Motif de l’annulation (obligatoire)', 'Patient indisponible')
    await click(buttonByName(root, 'Annuler le rendez-vous'))

    const cancel = callsTo(api, 'POST', /\/appointments\/.+\/cancel$/)
    expect(cancel).toHaveLength(1)
    expect(cancel[0]!.body).toEqual({ reason: 'Patient indisponible', expected_version: 1 })
    expect(textOf(root)).toContain('annulé sur le serveur')
    unmount()
  })

  it('s’ouvre par défaut sur le calendrier Semaine, bascule en Jour et seul « Afficher » lit la nouvelle période', async () => {
    // Constaté en CI un dimanche (police large) : le titre « Agenda du dimanche 8 novembre » passait de deux lignes à une
    // dès la sortie du champ « Jour », le bouton « Afficher » montait sous le clic qui le visait et le clic était perdu ;
    // l'écran affichait alors « Aucun rendez-vous ce jour-là » pour un jour qu'il n'avait pas lu.
    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': (request) =>
          json(200, {
            data: request.query.get('from') === '2026-10-19' ? [appointment()] : [],
          }),
      },
    })
    const { root, unmount } = await openApp('/agenda')
    await settle()
    expect(buttonByName(root, 'Semaine')?.getAttribute('aria-pressed')).toBe('true')
    expect(textOf(root)).toContain(
      'Agenda : semaine du lundi 19 octobre 2026 au dimanche 25 octobre 2026',
    )
    expect(textOf(root)).toContain('PATIENT FICTIF')
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain(
      '/agenda/nouveau?jour=2026-10-23&heure=09:00',
    )

    // Sortie du champ : la date est lue, mais rien n'est relu ni redessiné.
    await typeDate(root, 'Jour', '26/10/2026')
    expect(textOf(root)).toContain(
      'Agenda : semaine du lundi 19 octobre 2026 au dimanche 25 octobre 2026',
    )
    expect(textOf(root)).not.toContain('Agenda : semaine du lundi 26 octobre 2026')
    expect(textOf(root)).toContain('PATIENT FICTIF')
    expect(textOf(root)).not.toContain('Aucun rendez-vous ce jour-là')
    expect(callsTo(api, 'GET', /\/appointments$/)).toHaveLength(1)

    // « Afficher » lit la semaine saisie, puis le titre et les cartes la suivent.
    await click(buttonByName(root, 'Afficher'))
    const reads = callsTo(api, 'GET', /\/appointments$/)
    expect(reads).toHaveLength(2)
    expect(reads[1]!.query.get('from')).toBe('2026-10-26')
    expect(reads[1]!.query.get('to')).toBe('2026-11-01')
    expect(textOf(root)).toContain(
      'Agenda : semaine du lundi 26 octobre 2026 au dimanche 1 novembre 2026',
    )
    expect(textOf(root)).toContain('Aucun rendez-vous ce jour-là')
    expect(textOf(root)).not.toContain('PATIENT FICTIF')

    // Bascule en vue Jour : frise horaire bien disposée avec créneaux réservables à l'heure.
    await typeDate(root, 'Jour', '23/10/2026')
    await click(buttonByName(root, 'Jour'))
    expect(buttonByName(root, 'Jour')?.getAttribute('aria-pressed')).toBe('true')
    expect(textOf(root)).toContain('Agenda du vendredi 23 octobre 2026')
    expect(textOf(root)).toContain('08:00–12:00')
    expect([...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toContain(
      '/agenda/nouveau?jour=2026-10-23&heure=09:00',
    )
    unmount()
  })

  it('permet de renseigner directement l’heure lors de la prise et du déplacement d’un rendez-vous', async () => {
    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/patients/:id': () =>
          json(200, {
            data: {
              id: PATIENT,
              record_number: 'EE-2026-0001',
              last_name: 'PATIENT FICTIF',
              first_names: 'Test',
            },
          }),
        'GET /api/v1/agenda/slots': () =>
          json(200, {
            data: {
              date: '2026-10-23',
              resource_id: RESOURCE,
              service_id: SERVICE,
              duration_minutes: 30,
              slots: [
                { starts_at: '2026-10-23T07:00:00.000Z', ends_at: '2026-10-23T07:30:00.000Z' },
              ],
            },
          }),
        'POST /api/v1/appointments': () =>
          json(201, {
            data: appointment({
              starts_at: '2026-10-23T08:20:00.000Z',
              ends_at: '2026-10-23T08:50:00.000Z',
            }),
          }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment()] }),
        'POST /api/v1/appointments/:id/reschedule': () =>
          json(200, {
            data: appointment({
              starts_at: '2026-10-23T09:15:00.000Z',
              ends_at: '2026-10-23T09:45:00.000Z',
              version: 2,
            }),
          }),
      },
    })

    // Création avec heure préremplie dans l'URL puis modifiée à une minute libre (« 09h20 »).
    const { root, unmount } = await openApp(
      `/agenda/nouveau?patient=${PATIENT}&jour=2026-10-23&heure=08:00`,
    )
    await settle()
    expect((field(root, 'Heure') as HTMLInputElement).value).toBe('08:00')

    await choose(root, 'Prestation', SERVICE)
    await choose(root, 'Professionnel ou salle', RESOURCE)
    await settle()
    expect(root.querySelector<HTMLInputElement>('input[name="rdv-creneau"]')?.checked).toBe(true)

    await typeDate(root, 'Heure', '9h20')
    expect((field(root, 'Heure') as HTMLInputElement).value).toBe('09:20')
    await click(buttonByName(root, 'Confirmer le rendez-vous'))
    expect(textOf(root)).toContain('Rendez-vous confirmé par le serveur')
    const created = callsTo(api, 'POST', /\/appointments$/)
    expect(created).toHaveLength(1)
    expect(created[0]!.body).toMatchObject({
      starts_at: '2026-10-23T08:20:00.000Z',
      ends_at: '2026-10-23T08:50:00.000Z',
    })
    unmount()
    resetEverything()

    // Déplacement avec heure personnalisée.
    const moveApi = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment()] }),
        'GET /api/v1/agenda/slots': () =>
          json(200, {
            data: {
              date: '2026-10-23',
              resource_id: RESOURCE,
              service_id: SERVICE,
              duration_minutes: 30,
              slots: [],
            },
          }),
        'POST /api/v1/appointments/:id/reschedule': () =>
          json(200, {
            data: appointment({
              starts_at: '2026-10-23T09:15:00.000Z',
              ends_at: '2026-10-23T09:45:00.000Z',
              version: 2,
            }),
          }),
      },
    })
    const agendaApp = await openApp('/agenda')
    await settle()
    await click(buttonByLabel(agendaApp.root, /Déplacer le rendez-vous de/))
    expect((field(agendaApp.root, 'Nouvelle heure') as HTMLInputElement).value).toBe('08:00')
    await typeDate(agendaApp.root, 'Nouvelle heure', '10:15')
    await click(buttonByName(agendaApp.root, 'Déplacer le rendez-vous'))
    expect(textOf(agendaApp.root)).toContain('déplacé sur le serveur (10h15)')
    expect(callsTo(moveApi, 'POST', /\/appointments\/.+\/reschedule$/)[0]?.body).toMatchObject({
      starts_at: '2026-10-23T09:15:00.000Z',
      ends_at: '2026-10-23T09:45:00.000Z',
    })
    agendaApp.unmount()
  })

  it('sans agenda.write : aucune action, et le module fermé n’ouvre rien', async () => {
    stubSettingsApi({
      permissions: CASHIER,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment()] }),
      },
    })
    const { root, unmount } = await openApp('/agenda')
    await settle()
    expect(textOf(root)).toContain('PATIENT FICTIF')
    expect(buttonByLabel(root, /Annuler le rendez-vous de/)).toBeNull()
    expect(buttonByLabel(root, /Déplacer le rendez-vous de/)).toBeNull()
    expect(textOf(root)).not.toContain('Nouveau rendez-vous')
    unmount()

    // Nouvelle session : celle de l'écran précédent (tous modules ouverts) ne doit pas servir à la suivante.
    vi.unstubAllGlobals()
    resetEverything()
    stubSettingsApi({ permissions: RECEPTION, modules: ['today', 'patients'] })
    const closed = await openApp('/agenda')
    await settle()
    expect(textOf(closed.root)).not.toContain('Agenda :')
    expect(textOf(closed.root)).not.toContain('Agenda du')
    closed.unmount()
  })

  it('un rendez-vous n’est dit confirmé qu’à la réponse du serveur ; un créneau pris entre-temps est relu', async () => {
    let attempts = 0
    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/patients/:id': () =>
          json(200, {
            data: {
              id: PATIENT,
              record_number: 'EE-2026-0001',
              last_name: 'PATIENT FICTIF',
              first_names: 'Test',
            },
          }),
        'GET /api/v1/agenda/slots': () =>
          json(200, {
            data: {
              date: '2026-10-23',
              resource_id: RESOURCE,
              service_id: SERVICE,
              duration_minutes: 30,
              slots: [
                { starts_at: '2026-10-23T07:00:00.000Z', ends_at: '2026-10-23T07:30:00.000Z' },
              ],
            },
          }),
        'POST /api/v1/appointments': () => {
          attempts += 1
          return attempts === 1
            ? apiError(409, 'SLOT_UNAVAILABLE', 'Ce créneau n’est plus libre.')
            : json(201, { data: appointment() })
        },
      },
    })
    const { root, unmount } = await openApp(`/agenda/nouveau?patient=${PATIENT}`)
    await settle()
    expect(textOf(root)).toContain('PATIENT FICTIF')

    await choose(root, 'Prestation', SERVICE)
    await choose(root, 'Professionnel ou salle', RESOURCE)
    await settle()
    const radio = root.querySelector<HTMLInputElement>('input[name="rdv-creneau"]')
    expect(radio).not.toBeNull()
    radio!.checked = true
    radio!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()

    await click(buttonByName(root, 'Confirmer le rendez-vous'))
    expect(textOf(root)).toContain('Ce créneau n’est plus libre.')
    expect(textOf(root)).not.toContain('Rendez-vous confirmé')
    expect(callsTo(api, 'GET', /\/agenda\/slots$/).length).toBeGreaterThanOrEqual(2)

    const again = root.querySelector<HTMLInputElement>('input[name="rdv-creneau"]')
    again!.checked = true
    again!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    await click(buttonByName(root, 'Confirmer le rendez-vous'))
    expect(textOf(root)).toContain('Rendez-vous confirmé par le serveur')
    const created = callsTo(api, 'POST', /\/appointments$/)
    expect(created[1]!.body).toMatchObject({
      patient_id: PATIENT,
      resource_id: RESOURCE,
      service_id: SERVICE,
      expected_version: null,
    })
    unmount()
  })

  it('en vue Mois, affiche la grille calendrier et permet le 1-clic vers /agenda/nouveau?jour= et la fiche patient', async () => {
    const api = stubSettingsApi({
      permissions: [...RECEPTION, 'clinical.read'],
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment({ status: 'ARRIVED' })] }),
      },
    })
    const { root, unmount } = await openApp('/agenda')
    await settle()

    // Carte Arrivé : liens vers fiche patient, file du jour et Consultations.
    expect(root.querySelector(`a[href="/patients/${PATIENT}"]`)?.textContent).toContain(
      'PATIENT FICTIF',
    )
    expect(root.querySelector(`a[href="/patients/${PATIENT}"]`)).not.toBeNull()
    expect(
      [...root.querySelectorAll('a')].some(
        (anchor) =>
          anchor.getAttribute('href') === `/patients/${PATIENT}` &&
          anchor.textContent?.includes('Fiche du patient'),
      ),
    ).toBe(true)
    expect(
      [...root.querySelectorAll('a')].some(
        (anchor) =>
          anchor.getAttribute('href') === '/aujourdhui' &&
          anchor.textContent?.includes('Voir la file du jour'),
      ),
    ).toBe(true)
    expect(
      [...root.querySelectorAll('a')].some(
        (anchor) =>
          anchor.getAttribute('href') === '/consultations' &&
          anchor.textContent?.includes('Consultations'),
      ),
    ).toBe(true)

    await click(buttonByName(root, 'Mois'))
    expect(textOf(root)).toContain('octobre 2026')
    const monthRead = callsTo(api, 'GET', /\/appointments$/).at(-1)
    expect(monthRead?.query.get('from')).toBe('2026-09-28')
    expect(monthRead?.query.get('to')).toBe('2026-11-01')

    // Case du 28 octobre : clic sur le jour puis bouton 1-clic « Prendre RDV ce jour ».
    expect(root.querySelector('a[href="/agenda/nouveau?jour=2026-10-28"]')).not.toBeNull()
    await click(buttonByLabel(root, /^Voir le .*28 octobre/))
    expect(
      [...root.querySelectorAll('a')].some(
        (anchor) =>
          anchor.getAttribute('href') === '/agenda/nouveau?jour=2026-10-28' &&
          anchor.textContent?.includes('Prendre RDV ce jour'),
      ),
    ).toBe(true)
    unmount()
    resetEverything()

    // /agenda/nouveau?jour=2026-10-30 : présélectionne la ressource et la prestation uniques et charge les créneaux du 30/10.
    const prefilledApi = stubSettingsApi({
      permissions: [...RECEPTION, 'patient.create'],
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/agenda/slots': () =>
          json(200, {
            data: {
              date: '2026-10-30',
              resource_id: RESOURCE,
              service_id: SERVICE,
              duration_minutes: 30,
              slots: [],
            },
          }),
      },
    })
    const prefilled = await openApp('/agenda/nouveau?jour=2026-10-30')
    await settle()
    const slotsCall = callsTo(prefilledApi, 'GET', /\/agenda\/slots$/).at(-1)
    expect(slotsCall?.query.get('date')).toBe('2026-10-30')
    expect(slotsCall?.query.get('resource_id')).toBe(RESOURCE)
    expect(slotsCall?.query.get('service_id')).toBe(SERVICE)
    expect(prefilled.root.querySelector('a[href="/patients/nouveau"]')?.textContent).toContain(
      'Créer une fiche patient',
    )
    prefilled.unmount()
  })
})

describe('patients à rappeler', () => {
  it('note une tentative avec la version de la tâche, sans annoncer aucun envoi', async () => {
    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/contact-tasks': () => json(200, { data: [task()] }),
        'GET /api/v1/follow-ups': () => json(200, { data: [] }),
        'POST /api/v1/contact-tasks/:id/attempts': () =>
          json(201, {
            data: {
              attempt_id: '01J9ZXK4M2Q8R7S6T5V4W30X01',
              task: task({ status: 'CONTACTED', version: 2 }),
            },
          }),
      },
    })
    const { root, unmount } = await openApp('/suivis')
    await settle()

    expect(textOf(root)).toContain('l’application n’envoie aucun message')
    expect(textOf(root)).toContain('Appel téléphonique')
    await click(buttonByName(root, 'Noter un contact'))
    await choose(root, 'Résultat', 'CONTACTED')
    await click(buttonByName(root, 'Enregistrer la tentative'))

    const sent = callsTo(api, 'POST', /\/contact-tasks\/.+\/attempts$/)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toMatchObject({
      task_id: TASK,
      result: 'CONTACTED',
      next_status: 'CONTACTED',
      expected_version: 1,
    })
    expect(textOf(root)).toContain('enregistrée sur le serveur')
    unmount()
  })
})

describe('configuration de l’agenda', () => {
  it('une prestation s’ouvre à la réservation en ligne par une case, fermée tant qu’on ne la coche pas', async () => {
    const api = stubSettingsApi({
      permissions: ['users.manage', 'agenda.read'],
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'POST /api/v1/agenda/services': () =>
          json(201, {
            data: {
              id: '01J9ZXK4M2Q8R7S6T5V4W30S02',
              name: 'Examen en ligne',
              duration_minutes: 20,
              active: true,
              public_booking: true,
              version: 1,
            },
          }),
      },
    })
    const { root, unmount } = await openApp('/agenda/configuration')
    await settle()
    expect(textOf(root)).not.toContain('(réservable en ligne)')

    await click(buttonByName(root, 'Nouvelle prestation'))
    const box = field(root, 'Ouverte à la réservation en ligne') as HTMLInputElement
    expect(box.checked).toBe(false)
    await type(root, 'Nom de la prestation', 'Examen en ligne')
    await type(root, 'Durée (minutes)', '20')
    await click(buttonByName(root, 'Enregistrer la prestation'))
    expect(callsTo(api, 'POST', /\/agenda\/services$/)[0]?.body).toMatchObject({
      name: 'Examen en ligne',
      public_booking: false,
    })

    await click(buttonByName(root, 'Nouvelle prestation'))
    ;(field(root, 'Ouverte à la réservation en ligne') as HTMLInputElement).click()
    await type(root, 'Nom de la prestation', 'Examen en ligne')
    await type(root, 'Durée (minutes)', '20')
    await click(buttonByName(root, 'Enregistrer la prestation'))
    expect(callsTo(api, 'POST', /\/agenda\/services$/).at(-1)?.body).toMatchObject({
      name: 'Examen en ligne',
      public_booking: true,
    })
    unmount()
  })
})

describe('synchronisation Google Agenda', () => {
  it('propose le bouton 1-clic « Connecter Google Agenda » et masque les actions pour la caissière', async () => {
    const disconnectedStatus = {
      mode: 'live',
      oauth_configured: true,
      connected: false,
      redirect_uri: 'https://app-eagleseye.com/api/v1/integrations/google/oauth/callback',
      account: null,
      linked_resources_count: 0,
      active_resources_count: 1,
      last_sync_at: null,
      last_error_code: null,
      has_conflicts: false,
      states: [],
    }

    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [] }),
        'GET /api/v1/integrations/google/status': () => json(200, { data: disconnectedStatus }),
        'POST /api/v1/integrations/google/oauth/start': () =>
          json(200, {
            data: {
              authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
              mode: 'live',
            },
          }),
      },
    })

    const { root, unmount } = await openApp('/agenda')
    await settle()

    expect(textOf(root)).toContain('Google Agenda')
    const connectBtn = buttonByName(root, 'Connecter Google Agenda')
    expect(connectBtn).not.toBeNull()
    await click(connectBtn)
    expect(callsTo(api, 'POST', /\/integrations\/google\/oauth\/start$/)).toHaveLength(1)
    unmount()

    // Caissière (agenda.read uniquement) : ne voit pas le bouton de connexion.
    vi.unstubAllGlobals()
    resetEverything()
    stubSettingsApi({
      permissions: CASHIER,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [] }),
        'GET /api/v1/integrations/google/status': () => json(200, { data: disconnectedStatus }),
      },
    })
    const readOnly = await openApp('/agenda')
    await settle()
    expect(buttonByName(readOnly.root, 'Connecter Google Agenda')).toBeNull()
    readOnly.unmount()
  })

  it('affiche le compte connecté, synchronise manuellement et déconnecte après confirmation', async () => {
    const connectedStatus = {
      mode: 'live',
      oauth_configured: true,
      connected: true,
      redirect_uri: 'https://app-eagleseye.com/api/v1/integrations/google/oauth/callback',
      account: {
        id: '01J9ZXK4M2Q8R7S6T5V4W30G01',
        email: 'praticienne@gmail.com',
        display_name: 'Google Agenda (praticienne@gmail.com)',
        status: 'ACTIVE',
        calendar_id: 'primary',
        calendar_label: 'Agenda principal (praticienne@gmail.com)',
        available_calendars: [
          { id: 'primary', summary: 'Agenda principal (praticienne@gmail.com)', primary: true },
          { id: 'cabinet@group.calendar.google.com', summary: 'Cabinet optique', primary: false },
        ],
        auto_sync: true,
        token_expires_at: '2026-10-23T08:00:00.000Z',
        updated_at: '2026-10-23T06:00:00.000Z',
      },
      linked_resources_count: 1,
      active_resources_count: 1,
      last_sync_at: '2026-10-23T06:00:00.000Z',
      last_error_code: null,
      has_conflicts: false,
      states: [],
    }

    const api = stubSettingsApi({
      permissions: RECEPTION,
      handlers: {
        'GET /api/v1/agenda/configuration': () => json(200, { data: configuration() }),
        'GET /api/v1/appointments': () => json(200, { data: [appointment()] }),
        'GET /api/v1/integrations/google/status': () => json(200, { data: connectedStatus }),
        'POST /api/v1/integrations/google/sync': () =>
          json(200, {
            data: {
              synced_states: 1,
              pushed_appointments: 2,
              pulled_blocks: 1,
              conflicts: 0,
              states: [],
            },
          }),
        'POST /api/v1/integrations/google/disconnect': () =>
          json(200, {
            data: {
              ...connectedStatus,
              connected: false,
              account: null,
              linked_resources_count: 0,
            },
          }),
      },
    })

    const { root, unmount } = await openApp('/agenda?google=connected&synced=2')
    await settle()

    expect(textOf(root)).toContain('Google Agenda connecté')
    expect(textOf(root)).toContain('2 rendez-vous déjà synchronisé(s)')
    expect(textOf(root)).toContain('praticienne@gmail.com')

    await click(buttonByLabel(root, /^Synchroniser Google Agenda$/))
    expect(callsTo(api, 'POST', /\/integrations\/google\/sync$/)).toHaveLength(1)
    expect(textOf(root)).toContain('2 rendez-vous envoyé(s), 1 plage(s) Google importée(s)')

    await click(buttonByLabel(root, /^Déconnecter Google Agenda$/))
    expect(textOf(root)).toContain('Déconnecter Google Agenda ?')
    await click(buttonByName(root, 'Déconnecter Google Agenda'))
    expect(callsTo(api, 'POST', /\/integrations\/google\/disconnect$/)).toHaveLength(1)
    expect(textOf(root)).toContain('Google Agenda déconnecté')
    unmount()
  })
})
