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
  openConsultation,
  patchCalls,
  PATHS,
  resetEverything,
  SCALE_TENTHS,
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
  it('aucun identifiant DOM dupliqué sur la fiche unique (y compris dp-totale)', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    const ids = [...root.querySelectorAll('[id]')].map((el) => el.id).filter(Boolean)
    const duplicates = ids.filter((id, idx) => ids.indexOf(id) !== idx)
    expect(duplicates).toEqual([])
    expect(root.querySelectorAll('#dp-totale')).toHaveLength(1)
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

  it('acuité : « Appliquer aux 3 tableaux » et « Copier OD → OG » fonctionnent sur clic explicite', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await choice(root, 'Acuité de loin : échelle utilisée', 'Dixièmes (X/10)')
    await click(buttonByName(root, 'Appliquer aux 3 tableaux'))

    expect(box(group(root, 'Acuité de près : échelle utilisée'), 'Dixièmes (X/10)').checked).toBe(
      true,
    )
    expect(
      box(group(root, 'Acuité après correction : échelle utilisée'), 'Dixièmes (X/10)').checked,
    ).toBe(true)

    await type(root, 'Acuité de loin, sans correction, OD', '10/10')
    await type(root, 'Acuité de loin, avec correction, OD', '10/10')
    await click(buttonByName(root, 'Copier OD → OG'))

    expect(field(root, 'Acuité de loin, sans correction, OG').value).toBe('10/10')
    expect(field(root, 'Acuité de loin, avec correction, OG').value).toBe('10/10')

    await click(buttonByName(root, 'Enregistrer'))
    const body = patchCalls(api)[0]?.body as {
      step: { data: { acuities: { eye: string; scale_id: string; raw_value: string }[] } }
    }
    expect(body.step.data.acuities.every((row) => row.scale_id === SCALE_TENTHS)).toBe(true)
    expect(body.step.data.acuities).toHaveLength(4)
    unmount()
  })

  it('réfraction : reprise explicite de l’autoréfracteur, pas exacts ±0,25 en centièmes, puces d’addition et touche Entrée', async () => {
    stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await typeInto(root, 'mesure-AUTOREFRACTOR-OD-sphere', '-1,25')
    await typeInto(root, 'mesure-AUTOREFRACTOR-OD-cylinder', '+0,50')
    await typeInto(root, 'mesure-AUTOREFRACTOR-OD-axis', '90')
    await typeInto(root, 'mesure-AUTOREFRACTOR-OG-sphere', '-1,00')

    // Aucune copie automatique avant le clic explicite.
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-sphere') as HTMLInputElement).value).toBe('')

    await click(buttonByName(root, 'Reprendre l’autoréfracteur'))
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

    // Puce d'addition rapide : remplit OD et OG en un clic si aucune case addition n'est ciblée.
    await click(buttonByName(root, '+2,00'))
    expect((root.querySelector('#mesure-SUBJECTIVE-OD-addition') as HTMLInputElement).value).toBe(
      '+2,00',
    )
    expect((root.querySelector('#mesure-SUBJECTIVE-OG-addition') as HTMLInputElement).value).toBe(
      '+2,00',
    )
    unmount()
  })

  it('médicaments : choix rapide de posologie, fréquence et durée structurée (jamais pré-remplis d’office)', async () => {
    const api = stubConsultationApi()
    const { root, unmount } = await openConsultation()

    await click(buttonByName(root, 'Ajouter un médicament'))
    await type(root, 'Nom du médicament', 'Larmes artificielles')
    await choose(root, 'Forme', 'DROPS')

    // Rien n'est pré-rempli automatiquement (AT20).
    expect(field(root, 'Posologie').value).toBe('')
    expect(field(root, 'Durée structurée : nombre').value).toBe('')

    await click(buttonByName(root, '1 goutte dans chaque œil'))
    await click(buttonByName(root, '3×/jour'))
    await click(buttonByName(root, '15 jours'))

    expect(field(root, 'Posologie').value).toBe('1 goutte dans chaque œil')
    expect(field(root, 'Fréquence').value).toBe('3×/jour')
    expect(field(root, 'Durée (texte)').value).toBe('15 jours')
    expect(field(root, 'Durée structurée : nombre').value).toBe('15')
    expect((field(root, 'Durée structurée : unité') as HTMLSelectElement).value).toBe('DAY')

    await click(buttonByName(root, 'Enregistrer'))
    const orders = (
      patchCalls(api)[0]?.body as { step: { data: { orders: Record<string, unknown>[] } } }
    ).step.data.orders
    expect(orders[0]).toMatchObject({
      dosage: '1 goutte dans chaque œil',
      frequency: '3×/jour',
      duration_text: '15 jours',
      duration_value: 15,
      duration_unit: 'DAY',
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
})
