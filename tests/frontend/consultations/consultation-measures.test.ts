import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  apiError,
  buttonByName,
  callsTo,
  choose,
  click,
  consultation,
  field,
  group,
  openConsultation,
  patchCalls,
  PATHS,
  resetEverything,
  SCALE_NEAR,
  SCALE_TENTHS,
  scales,
  stubConsultationApi,
  textOf,
  type,
} from './support'

// Étapes mesurées et médicaments (C02, C04) dans l'écran de consultation : acuités avec l'échelle choisie
// (aucune conversion, valeur lue conservée), réfraction par stade et par œil, centrage sans valeur fabriquée,
// médicaments en saisie libre contrôlée. Chaque étape s'enregistre sur le serveur. Données FICTIVES.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-22T09:42:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  resetEverything()
})

async function goToStep(root: HTMLElement, position: number): Promise<void> {
  const stepper = root.querySelector('nav[aria-label="Étapes de la consultation"]') as HTMLElement
  await click([...stepper.querySelectorAll('button')][position - 1] ?? null)
}

async function typeInto(root: HTMLElement, id: string, value: string): Promise<void> {
  const element = root.querySelector(`[id="${id}"]`)
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
    throw new Error(`Contrôle « ${id} » introuvable.`)
  }
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

function sentData(api: ReturnType<typeof stubConsultationApi>): Record<string, unknown> {
  const body = patchCalls(api).at(-1)?.body
  return (body?.['step'] as { data: Record<string, unknown> }).data
}

describe('étape 3 : acuité visuelle', () => {
  it('lit les échelles du cabinet et envoie la valeur lue telle que saisie (loin : Dixièmes OD/OG ; près : Parinaud OU)', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    expect(callsTo(api, 'GET', PATHS.scales)).toHaveLength(1)
    expect(textOf(root)).toContain('Échelles de démonstration : non validées cliniquement')
    // Acuité de loin : Dixièmes uniquement, OD et OG uniquement (sans OU ni Parinaud).
    await type(root, 'Acuité de loin, sans correction, OD', ' 8/10 ')
    await type(root, 'Acuité de loin, sans correction, OG', '0')
    // Acuité de près : Parinaud uniquement, OU uniquement (sans OD, OG ni Dixièmes).
    await type(root, 'Acuité de près, avec correction, OU', 'P2')
    await click(buttonByName(root, 'Enregistrer'))

    expect(patchCalls(api)[0]?.path).toContain('/steps/VISUAL_ACUITY')
    const acuities = sentData(api)['acuities'] as Record<string, unknown>[]
    expect(
      acuities.map((row) => [
        row['distance'],
        row['eye'],
        row['raw_value'],
        row['scale_id'],
        row['normalized_value'],
      ]),
    ).toEqual([
      ['FAR', 'OD', '8/10', SCALE_TENTHS, null],
      ['FAR', 'OG', '0', SCALE_TENTHS, null],
      ['NEAR', 'OU', 'P2', SCALE_NEAR, null],
    ])
    expect(textOf(root)).toContain('Enregistré sur le serveur à 10h42')
    unmount()
  })

  it('une valeur sans échelle n’est pas envoyée lorsque plusieurs échelles compatibles existent', async () => {
    const snellenScale = {
      id: '01J9ZXK4M2Q8R7S6T5V4W30703',
      code: 'SNELLEN',
      label: 'Snellen (6/6)',
      description: null,
      active: true,
    }
    const api = stubConsultationApi({ scales: [...scales(), snellenScale] })
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    await type(root, 'Acuité de loin, sans correction, OD', '8/10')
    await click(buttonByName(root, 'Enregistrer'))

    expect(patchCalls(api)).toHaveLength(0)
    expect(textOf(root)).toContain('choisissez l’échelle utilisée')
    unmount()
  })

  it('aucune échelle configurée : dit, aucune échelle n’est devinée', async () => {
    stubConsultationApi({ scales: [] })
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    expect(textOf(root)).toContain('Aucune échelle d’acuité n’est configurée pour ce cabinet')
    // Aucune échelle à choisir : ni liste, ni bouton radio, ni valeur usuelle proposée dans la rubrique Acuité.
    expect(() => group(root, 'Acuité de loin : échelle utilisée')).toThrow()
    const acuitySection = root.querySelector('#section-VISUAL_ACUITY') as HTMLElement
    expect(acuitySection.querySelectorAll('input[type="radio"]')).toHaveLength(0)
    unmount()
  })

  it('échelles illisibles : dit, l’échelle n’est pas choisie à la place du professionnel', async () => {
    stubConsultationApi({
      handlers: { getScales: () => apiError(500, 'INTERNAL_ERROR', 'Erreur interne.') },
    })
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    expect(textOf(root)).toContain('Les échelles d’acuité n’ont pas pu être lues')
    unmount()
  })
})

describe('étape 4 : réfraction', () => {
  it('chaque stade affiché et chaque œil ont leur ligne ; la virgule est admise, rien n’est arrondi ni transposé', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 4)

    expect(root.querySelector('#mesure-AUTOREFRACTOR-OD-sphere')).toBeNull()
    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,25')
    await typeInto(root, 'mesure-OBJECTIVE-OD-cylinder', '+0,50')
    await typeInto(root, 'mesure-OBJECTIVE-OD-axis', '90')
    await typeInto(root, 'mesure-SUBJECTIVE-OG-sphere', '0')
    await typeInto(root, 'mesure-SUBJECTIVE-OG-addition', '2,25')
    await click(buttonByName(root, 'Enregistrer'))

    const measurements = sentData(api)['measurements'] as Record<string, unknown>[]
    expect(
      measurements.map((row) => [
        row['stage'],
        row['eye'],
        row['sphere'],
        row['cylinder'],
        row['axis'],
        row['addition'],
      ]),
    ).toEqual([
      ['OBJECTIVE', 'OD', '-1.25', '0.50', 90, null],
      ['SUBJECTIVE', 'OG', '0.00', null, null, '2.25'],
    ])
    unmount()
  })

  it('un dossier déjà enregistré avec un autoréfracteur continue d’afficher ses mesures sans perte', async () => {
    stubConsultationApi({
      consultation: consultation({
        status: 'IN_PROGRESS',
        version: 2,
        steps: {
          REFRACTION: {
            measurements: [
              {
                id: '01J9ZXK4M2Q8R7S6T5V4W30A01',
                stage: 'AUTOREFRACTOR',
                eye: 'OD',
                sphere: '-1.50',
                cylinder: null,
                axis: null,
                addition: null,
              },
            ],
            ametropias: [],
            observations: null,
          },
        },
      }),
    })
    const { root, unmount } = await openConsultation()
    expect((root.querySelector('#mesure-AUTOREFRACTOR-OD-sphere') as HTMLInputElement).value).toBe(
      '-1,50',
    )
    unmount()
  })

  it('une mesure à trois décimales est refusée à l’écran, jamais arrondie, et rien n’est envoyé', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 4)

    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,255')
    await click(buttonByName(root, 'Enregistrer'))

    expect(patchCalls(api)).toHaveLength(0)
    expect(textOf(root)).toContain('Deux décimales au plus : la valeur n’est jamais arrondie.')
    expect(
      (root.querySelector('[id="mesure-OBJECTIVE-OD-sphere"]') as HTMLInputElement).value,
    ).toBe('-1,255')
    unmount()
  })

  it('un pas inhabituel est signalé sans bloquer l’enregistrement', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 4)

    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,10')

    expect(textOf(root)).toContain('ce n’est pas un multiple du pas usuel de 0,25')
    await click(buttonByName(root, 'Enregistrer'))
    expect(patchCalls(api)).toHaveLength(1)
    unmount()
  })
})

describe('centrage retiré de la fiche de consultation', () => {
  it('aucune section ni champ Centrage n’est affiché, même si un dossier existant contient des valeurs serveur', async () => {
    stubConsultationApi({
      consultation: consultation({
        status: 'IN_PROGRESS',
        version: 2,
        steps: {
          CENTERING: {
            centering_id: '01J9ZXK4M2Q8R7S6T5V4W30C01',
            pd_total: '62.00',
            pd_od: '31.00',
            pd_og: '31.00',
            inconsistency_reason: null,
          },
        },
      }),
    })
    const { root, unmount } = await openConsultation()

    expect(root.querySelector('#section-CENTERING')).toBeNull()
    expect(root.querySelector('#dp-totale')).toBeNull()
    expect(textOf(root)).not.toContain('Centrage')
    unmount()
  })
})

describe('étape 5 : médicaments', () => {
  it('ajoute un médicament en saisie libre, sans posologie déduite, et l’enregistre', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 5)
    expect(textOf(root)).toContain('Aucun médicament prescrit à cette consultation.')

    await click(buttonByName(root, 'Ajouter un médicament'))
    await type(root, 'Nom du médicament', 'Collyre fictif')
    await choose(root, 'Forme', 'DROPS')
    await click(buttonByName(root, 'Enregistrer'))

    const orders = sentData(api)['orders'] as Record<string, unknown>[]
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({
      name: 'Collyre fictif',
      form: 'DROPS',
      dosage: null,
      frequency: null,
      duration_value: null,
      duration_unit: null,
      instructions: null,
    })
    unmount()
  })

  it('un médicament sans nom n’est pas envoyé', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 5)

    await click(buttonByName(root, 'Ajouter un médicament'))
    await choose(root, 'Forme', 'TABLET')
    await click(buttonByName(root, 'Enregistrer'))

    expect(patchCalls(api)).toHaveLength(0)
    expect(textOf(root)).toContain('le nom du médicament est obligatoire')
    unmount()
  })

  it('un médicament déjà enregistré se relit tel quel', async () => {
    stubConsultationApi({
      consultation: consultation({
        status: 'IN_PROGRESS',
        version: 2,
        steps: {
          MEDICATIONS: {
            orders: [
              {
                id: '01J9ZXK4M2Q8R7S6T5V4W30B01',
                catalog_item_id: null,
                name: 'Pommade fictive',
                form: 'OINTMENT',
                form_other: null,
                strength: null,
                dosage: '1 application',
                frequency: 'Le soir',
                duration_text: null,
                duration_value: 5,
                duration_unit: 'DAY',
                instructions: null,
              },
            ],
          },
        },
      }),
    })
    const { root, unmount } = await openConsultation()
    await goToStep(root, 5)

    expect(field(root, 'Nom du médicament').value).toBe('Pommade fictive')
    expect(field(root, 'Posologie').value).toBe('1 application')
    expect(field(root, 'Durée structurée : nombre').value).toBe('5')
    unmount()
  })
})

describe('étape 1 : plaintes et symptômes masqués par défaut', () => {
  it('absents d’une nouvelle consultation, mais relus et éditables si un dossier existant les contient', async () => {
    const api = stubConsultationApi({
      consultation: consultation({
        status: 'IN_PROGRESS',
        version: 2,
        steps: {
          ANAMNESIS: {
            symptoms: 'Gêne au réveil',
            wears_glasses: null,
            glasses_duration: null,
            previous_correction_available: null,
            complaints: [],
          },
        },
      }),
    })
    const { root, unmount } = await openConsultation()

    expect(field(root, 'Plaintes et symptômes').value).toBe('Gêne au réveil')
    expect(textOf(root)).not.toContain('Symptômes courants')
    await type(root, 'Plaintes et symptômes', 'Gêne au réveil, Vision floue')
    await click(buttonByName(root, 'Enregistrer'))
    expect(sentData(api)['symptoms']).toBe('Gêne au réveil, Vision floue')
    unmount()
  })
})

describe('étape 3 : valeurs usuelles de l’acuité', () => {
  it('les boutons remplissent sans correction OD puis OG, puis avec correction, avec l’échelle du groupe', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    const farSection = root.querySelector('#section-VISUAL_ACUITY section') as HTMLElement
    // Acuité de loin : Dixièmes imposé d'office, OD et OG uniquement (sans Parinaud ni Les deux yeux).
    expect(textOf(farSection)).not.toContain('Parinaud')
    expect(textOf(farSection)).not.toContain('Les deux yeux')
    expect(textOf(farSection)).toContain('touchez une valeur pour remplir sans correction, OD')

    await click(buttonByName(farSection, '10/10'))
    await click(buttonByName(farSection, '9/10'))
    expect(field(root, 'Acuité de loin, sans correction, OD').value).toBe('10/10')
    expect(field(root, 'Acuité de loin, sans correction, OG').value).toBe('9/10')
    expect(textOf(farSection)).toContain('touchez une valeur pour remplir avec correction, OD')

    // Une case touchée devient la cible : le bouton y écrit, puis passe à la case vide suivante.
    field(root, 'Acuité de loin, avec correction, OG').dispatchEvent(
      new FocusEvent('focusin', { bubbles: true }),
    )
    await flushPromises()
    await click(buttonByName(farSection, 'CLD'))
    expect(field(root, 'Acuité de loin, avec correction, OG').value).toBe('CLD')

    await click(buttonByName(root, 'Enregistrer'))
    const acuities = sentData(api)['acuities'] as Record<string, unknown>[]
    expect(
      acuities.map((row) => [row['correction'], row['eye'], row['raw_value'], row['scale_id']]),
    ).toEqual([
      ['WITHOUT', 'OD', '10/10', SCALE_TENTHS],
      ['WITHOUT', 'OG', '9/10', SCALE_TENTHS],
      ['WITH', 'OG', 'CLD', SCALE_TENTHS],
    ])
    unmount()
  })

  it('acuité de près : laisse Parinaud et les deux yeux (OU) uniquement, sans Dixièmes ni OD/OG', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    const nearSection = [...root.querySelectorAll('#section-VISUAL_ACUITY section')].find(
      (el) => el.querySelector('section') !== null && textOf(el).includes('Acuité de près'),
    ) as HTMLElement
    expect(textOf(nearSection)).toContain('Parinaud')
    expect(textOf(nearSection)).not.toContain('Dixièmes')
    expect(textOf(nearSection)).not.toContain('Œil droit')
    expect(textOf(nearSection)).not.toContain('Œil gauche')
    expect(textOf(nearSection)).toContain('Les deux yeux')
    await click(buttonByName(nearSection, 'P2'))
    await click(buttonByName(root, 'Enregistrer'))

    const acuities = sentData(api)['acuities'] as Record<string, unknown>[]
    expect(
      acuities.map((row) => [
        row['context'],
        row['distance'],
        row['correction'],
        row['eye'],
        row['raw_value'],
        row['scale_id'],
      ]),
    ).toEqual([['PRELIMINARY', 'NEAR', 'WITHOUT', 'OU', 'P2', SCALE_NEAR]])
    unmount()
  })

  it('acuité après correction : laisse Dixièmes et les deux yeux (OU) uniquement', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    const postSection = [...root.querySelectorAll('#section-VISUAL_ACUITY section')].find(
      (el) =>
        el.querySelector('section') !== null && textOf(el).includes('Acuité après correction'),
    ) as HTMLElement
    expect(textOf(postSection)).not.toContain('Parinaud')
    expect(textOf(postSection)).not.toContain('Œil droit')
    expect(textOf(postSection)).not.toContain('Œil gauche')
    expect(textOf(postSection)).toContain('Les deux yeux')
    await click(buttonByName(postSection, '10/10'))
    await click(buttonByName(root, 'Enregistrer'))

    const acuities = sentData(api)['acuities'] as Record<string, unknown>[]
    expect(
      acuities.map((row) => [
        row['context'],
        row['distance'],
        row['eye'],
        row['raw_value'],
        row['scale_id'],
      ]),
    ).toEqual([['POST_REFRACTION', 'UNSPECIFIED', 'OU', '10/10', SCALE_TENTHS]])
    unmount()
  })

  it('une seule échelle active au cabinet : elle s’applique d’office et son choix n’est pas proposé', async () => {
    const [tenths] = scales()
    const api = stubConsultationApi({ scales: tenths === undefined ? [] : [tenths] })
    const { root, unmount } = await openConsultation()
    await goToStep(root, 3)

    expect(textOf(root)).not.toContain('Acuité de loin : échelle utilisée')
    const acuitySection = root.querySelector('#section-VISUAL_ACUITY') as HTMLElement
    expect(acuitySection.querySelectorAll('input[type="radio"]')).toHaveLength(0)
    expect(textOf(root)).toContain('Échelle utilisée : Dixièmes (X/10) — DÉMONSTRATION')
    await type(root, 'Acuité de loin, sans correction, OD', '8/10')
    await click(buttonByName(root, 'Enregistrer'))

    const acuities = sentData(api)['acuities'] as Record<string, unknown>[]
    expect(acuities.map((row) => [row['raw_value'], row['scale_id']])).toEqual([
      ['8/10', SCALE_TENTHS],
    ])
    unmount()
  })
})

describe('étape 4 et 5 : réfraction et médicaments enregistrés d’un seul geste sur la fiche unique', () => {
  const stepOf = (call: { path: string } | undefined): string | undefined =>
    call?.path.split('/steps/')[1]

  it('saisis à la suite sur la fiche unique, réfraction puis médicaments partent en un seul clic sur Enregistrer', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    expect(textOf(root)).toContain('Réfraction objective (OD puis OG).')
    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,25')
    await click(buttonByName(root, 'Ajouter un médicament'))
    await type(root, 'Nom du médicament', 'Collyre fictif')
    await choose(root, 'Forme', 'DROPS')
    await click(buttonByName(root, 'Enregistrer'))

    const calls = patchCalls(api)
    expect(calls.map((call) => stepOf(call))).toEqual(['REFRACTION', 'MEDICATIONS'])
    expect(calls.map((call) => call.body?.['expected_version'])).toEqual([1, 2])
    const orders = (calls[1]?.body?.['step'] as { data: { orders: Record<string, unknown>[] } })
      .data.orders
    expect(orders[0]).toMatchObject({ name: 'Collyre fictif', form: 'DROPS' })
    expect(textOf(root)).toContain('Enregistré sur le serveur')
    unmount()
  })

  it('un médicament invalide (sans nom) est refusé avant tout envoi, sans envoyer la réfraction', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,00')
    await click(buttonByName(root, 'Ajouter un médicament'))
    await choose(root, 'Forme', 'DROPS')
    await click(buttonByName(root, 'Enregistrer'))

    expect(patchCalls(api)).toHaveLength(0)
    expect(textOf(root)).toContain('le nom du médicament est obligatoire')
    unmount()
  })
})
