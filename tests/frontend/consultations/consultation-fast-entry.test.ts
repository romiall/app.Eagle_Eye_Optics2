import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  box,
  buttonByName,
  callsTo,
  choice,
  choose,
  click,
  field,
  group,
  hasField,
  openConsultation,
  patchCalls,
  PATHS,
  resetEverything,
  SCALE_NEAR,
  SCALE_TENTHS,
  scales,
  stubConsultationApi,
  textOf,
  toggle,
  type,
} from './support'

// Accélérateurs de saisie rapide sur la fiche unique de consultation : aucun champ n'est rempli ni copié
// automatiquement (chaque geste est un clic explicite), tout est visible sur une page sans doublon d'ID.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-22T09:42:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
  resetEverything()
})

async function typeInto(root: HTMLElement, id: string, value: string): Promise<void> {
  const element = root.querySelector(`[id="${id}"]`) as HTMLInputElement
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

describe('fiche unique et saisie rapide', () => {
  it('aucun identifiant DOM dupliqué sur la fiche unique (et section Centrage absente)', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    const ids = [...root.querySelectorAll('[id]')].map((el) => el.id).filter(Boolean)
    const duplicates = ids.filter((id, idx) => ids.indexOf(id) !== idx)
    expect(duplicates).toEqual([])
    expect(root.querySelector('#section-CENTERING')).toBeNull()
    expect(root.querySelector('#dp-totale')).toBeNull()
    unmount()
  })

  it('antécédents : « Tout marquer : Aucun connu (RAS) » ne coche que les groupes vides sans écraser ceux déjà remplis', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await toggle(group(root, 'Antécédents médicaux'), 'Diabète')
    await click(buttonByName(root, 'Tout marquer : Aucun connu (RAS)'))

    expect(box(group(root, 'Antécédents oculaires'), 'Aucun connu').checked).toBe(true)
    expect(box(group(root, 'Antécédents familiaux oculaires'), 'Aucun connu').checked).toBe(true)
    // Le groupe déjà renseigné est préservé tel quel.
    expect(box(group(root, 'Antécédents médicaux'), 'Diabète').checked).toBe(true)
    expect(box(group(root, 'Antécédents médicaux'), 'Aucun connu').checked).toBe(false)

    await click(buttonByName(root, 'Enregistrer'))
    expect(patchCalls(api)).toHaveLength(1)
    expect(patchCalls(api)[0]?.path).toContain('/steps/HISTORIES')
    unmount()
  })

  it('acuité : loin (Dixièmes, OD/OG), près (Parinaud, OU) et après correction (Dixièmes, OU), avec « Copier OD → OG »', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    // Acuité de loin : Dixièmes uniquement, OD et OG uniquement (sans OU ni Parinaud).
    expect(hasField(root, 'Acuité de loin, sans correction, OD')).toBe(true)
    expect(hasField(root, 'Acuité de loin, sans correction, OG')).toBe(true)
    expect(hasField(root, 'Acuité de loin, sans correction, OU')).toBe(false)
    expect(hasField(root, 'Acuité de loin, avec correction, OU')).toBe(false)
    expect(() => group(root, 'Acuité de loin : échelle utilisée')).toThrow()

    // Acuité de près : Parinaud uniquement, OU uniquement (sans OD, OG ni Dixièmes).
    expect(hasField(root, 'Acuité de près, sans correction, OD')).toBe(false)
    expect(hasField(root, 'Acuité de près, sans correction, OG')).toBe(false)
    expect(hasField(root, 'Acuité de près, sans correction, OU')).toBe(true)
    expect(hasField(root, 'Acuité de près, avec correction, OU')).toBe(true)
    expect(() => group(root, 'Acuité de près : échelle utilisée')).toThrow()

    // Acuité après correction : ni Parinaud, ni OD, ni OG — uniquement Dixièmes et OU (Les deux yeux).
    expect(hasField(root, 'Acuité après correction, avec correction, OD')).toBe(false)
    expect(hasField(root, 'Acuité après correction, avec correction, OG')).toBe(false)
    expect(hasField(root, 'Acuité après correction, avec correction, OU')).toBe(true)
    expect(() => group(root, 'Acuité après correction : échelle utilisée')).toThrow()

    await type(root, 'Acuité de loin, sans correction, OD', '10/10')
    await type(root, 'Acuité de loin, avec correction, OD', '10/10')
    await click(buttonByName(root, 'Copier OD → OG'))

    expect(field(root, 'Acuité de loin, sans correction, OG').value).toBe('10/10')
    expect(field(root, 'Acuité de loin, avec correction, OG').value).toBe('10/10')

    await type(root, 'Acuité de près, sans correction, OU', 'P2')
    await click(buttonByName(root, 'Enregistrer'))
    const body = patchCalls(api)[0]?.body as {
      step: {
        data: { acuities: { distance: string; eye: string; scale_id: string; raw_value: string }[] }
      }
    }
    expect(body.step.data.acuities).toHaveLength(5)
    expect(
      body.step.data.acuities
        .filter((row) => row.distance === 'FAR')
        .every((row) => row.scale_id === SCALE_TENTHS),
    ).toBe(true)
    expect(body.step.data.acuities.find((row) => row.distance === 'NEAR')).toMatchObject({
      eye: 'OU',
      scale_id: SCALE_NEAR,
      raw_value: 'P2',
    })
    unmount()
  })

  it('acuité : « Appliquer aux autres tableaux » propage l’échelle choisie entre tableaux compatibles quand plusieurs échelles de loin existent', async () => {
    stubConsultationApi({
      scales: [
        ...scales(),
        {
          id: '01J9ZXK4M2Q8R7S6T5V4W30703',
          code: 'SNELLEN',
          label: 'Snellen (6/6)',
          description: null,
          active: true,
        },
      ],
    })
    const { root, unmount } = await openConsultation()

    await choice(root, 'Acuité de loin : échelle utilisée', 'Dixièmes (X/10)')
    await click(buttonByName(root, 'Appliquer aux autres tableaux'))

    expect(
      box(group(root, 'Acuité après correction : échelle utilisée'), 'Dixièmes (X/10)').checked,
    ).toBe(true)
    unmount()
  })

  it('réfraction : objective ouverte sans autoréfracteur, reprise explicite de l’objective, pas exacts ±0,25 et touche Entrée (sans addition rapide)', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    // Autoréfracteur et Addition rapide ne sont plus proposés sur une nouvelle consultation.
    expect(root.querySelector('#mesure-AUTOREFRACTOR-OD-sphere')).toBeNull()
    expect(textOf(root)).not.toContain('Addition rapide')
    expect(buttonByName(root, '+2,00')).toBeNull()

    await typeInto(root, 'mesure-OBJECTIVE-OD-sphere', '-1,25')
    await typeInto(root, 'mesure-OBJECTIVE-OD-cylinder', '+0,50')
    await typeInto(root, 'mesure-OBJECTIVE-OD-axis', '90')
    await typeInto(root, 'mesure-OBJECTIVE-OG-sphere', '-1,00')

    // Aucune copie automatique avant le clic explicite.
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-sphere') as HTMLInputElement).value).toBe('')

    await click(buttonByName(root, 'Reprendre l’objective'))
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-sphere') as HTMLInputElement).value).toBe(
      '-1,25',
    )
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-cylinder') as HTMLInputElement).value).toBe(
      '+0,50',
    )
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-axis') as HTMLInputElement).value).toBe('90')
    expect((root.querySelector('#mesure-SUBJECTIVE-OG-sphere') as HTMLInputElement).value).toBe(
      '-1,00',
    )

    // Focus sur sphère subjective OD -> boutons exacts -0,25 / +0,25 / 0,00.
    const subjOdSphere = root.querySelector('#mesure-SUBJECTIVE-OD-sphere') as HTMLInputElement
    subjOdSphere.focus()
    subjOdSphere.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await flushPromises()
    await click(buttonByName(root, '−0,25'))
    expect(subjOdSphere.value).toBe('-1,50')
    await click(buttonByName(root, '+0,50'))
    expect(subjOdSphere.value).toBe('-1,00')

    // Touche Entrée avance à la case suivante (cylindre OD) sans soumettre.
    subjOdSphere.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await flushPromises()
    expect(document.activeElement?.id).toBe('mesure-SUBJECTIVE-OD-cylinder')
    unmount()
  })

  it('médicaments : uniquement nom, forme et ajout d’un autre médicament (aucun dosage, posologie, fréquence, durée ni instructions)', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await click(buttonByName(root, 'Ajouter un médicament'))
    await type(root, 'Nom du médicament', 'Larmes artificielles')
    await choose(root, 'Forme', 'DROPS')

    expect(hasField(root, 'Dosage ou concentration')).toBe(false)
    expect(hasField(root, 'Posologie')).toBe(false)
    expect(hasField(root, 'Fréquence')).toBe(false)
    expect(hasField(root, 'Durée (texte)')).toBe(false)
    expect(hasField(root, 'Durée structurée : nombre')).toBe(false)
    expect(hasField(root, 'Instructions')).toBe(false)
    expect(textOf(root)).not.toContain('Aucune posologie')

    await click(buttonByName(root, 'Ajouter un médicament'))
    const secondName = root.querySelector('#medicament-2-nom') as HTMLInputElement
    secondName.value = 'Collyre antiseptique'
    secondName.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    const secondForm = root.querySelector('#medicament-2-forme') as HTMLSelectElement
    secondForm.value = 'OINTMENT'
    secondForm.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()

    await click(buttonByName(root, 'Enregistrer'))
    const orders = (
      patchCalls(api)[0]?.body as { step: { data: { orders: Record<string, unknown>[] } } }
    ).step.data.orders
    expect(orders).toHaveLength(2)
    expect(orders[0]).toMatchObject({
      name: 'Larmes artificielles',
      form: 'DROPS',
      strength: null,
      dosage: null,
      frequency: null,
      duration_text: null,
      duration_value: null,
      duration_unit: null,
      instructions: null,
    })
    expect(orders[1]).toMatchObject({
      name: 'Collyre antiseptique',
      form: 'OINTMENT',
    })
    unmount()
  })

  it('conclusion : puces de formules rapides et « Enregistrer et terminer » sur un brouillon', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await toggle(root, 'Vision floue')
    await click(buttonByName(root, 'Correction optique prescrite'))
    await click(buttonByName(root, 'Contrôle dans 1 an'))

    expect(field(root, 'Conclusion').value).toBe(
      'Correction optique prescrite. Contrôle dans 1 an.',
    )

    // En un clic : enregistre les rubriques modifiées puis ouvre la confirmation sur l'état enregistré.
    await click(buttonByName(root, 'Enregistrer et terminer'))

    expect(patchCalls(api).map((call) => call.path.split('/').pop())).toEqual([
      'ANAMNESIS',
      'CONCLUSION',
    ])
    const dialog = root.querySelector('dialog') as HTMLDialogElement
    expect(dialog).not.toBeNull()
    expect(textOf(dialog)).toContain('Terminer l’examen ?')
    expect(callsTo(api, 'POST', PATHS.complete)).toHaveLength(0)
    unmount()
  })

  it('raccourci clavier Ctrl+S enregistre les rubriques modifiées', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await toggle(root, 'Douleur')
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true }),
    )
    await flushPromises()

    expect(patchCalls(api)).toHaveLength(1)
    expect(textOf(root)).toContain('Enregistré sur le serveur')
    unmount()
  })

  it('aucun champ retiré (commentaires, plaintes, symptômes courants, autoréfracteur, addition rapide, OD/OG après correction, centrage) sur une nouvelle consultation', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    expect(hasField(root, 'Plaintes et symptômes')).toBe(false)
    expect(textOf(root)).not.toContain('Symptômes courants')
    expect(hasField(root, 'Commentaires sur les antécédents oculaires')).toBe(false)
    expect(hasField(root, 'Commentaires sur les antécédents médicaux')).toBe(false)
    expect(hasField(root, 'Commentaires sur les antécédents familiaux oculaires')).toBe(false)
    expect(hasField(root, 'Acuité après correction, avec correction, OD')).toBe(false)
    expect(hasField(root, 'Acuité après correction, avec correction, OG')).toBe(false)
    expect(hasField(root, 'Acuité après correction, avec correction, OU')).toBe(true)
    expect(root.querySelector('#mesure-AUTOREFRACTOR-OD-sphere')).toBeNull()
    expect(textOf(root)).not.toContain('Addition rapide')
    expect(textOf(root)).not.toContain('Choix du professionnel : aucun n’est déduit des chiffres.')
    expect(hasField(root, 'Observations')).toBe(false)
    expect(root.querySelector('#section-CENTERING')).toBeNull()
    expect(textOf(root)).not.toContain('Centrage')

    await click(buttonByName(root, 'Ajouter un médicament'))
    expect(hasField(root, 'Instructions')).toBe(false)
    unmount()
  })

  it('raccourcis express : 10/10 OD & OG et 10/10 après correction (OU en dixièmes)', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    // Acuité après correction : Dixièmes imposé, 1 clic remplit OU (Les deux yeux).
    const postSection = [...root.querySelectorAll('#section-VISUAL_ACUITY section')].find(
      (el) =>
        el.querySelector('section') !== null && textOf(el).includes('Acuité après correction'),
    ) as HTMLElement
    expect(textOf(postSection)).toContain('Échelle utilisée : Dixièmes (X/10)')
    expect(textOf(postSection)).not.toContain('Parinaud')
    await click(buttonByName(postSection, '10/10'))
    expect(field(root, 'Acuité après correction, avec correction, OU').value).toBe('10/10')

    // Acuité de loin : Dixièmes imposé, 1 clic sur 10/10 OD & OG directement sans choisir de radio.
    await click(buttonByName(root, '10/10 OD & OG'))
    expect(field(root, 'Acuité de loin, sans correction, OD').value).toBe('10/10')
    expect(field(root, 'Acuité de loin, sans correction, OG').value).toBe('10/10')
    unmount()
  })
})
