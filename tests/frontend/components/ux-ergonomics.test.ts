import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import CashChangeHelper from '@/components/billing/CashChangeHelper.vue'
import ComboboxField, { type ComboboxOption } from '@/components/form/ComboboxField.vue'
import TextField from '@/components/form/TextField.vue'
import PaginationControls from '@/components/ui/PaginationControls.vue'
import { blankRefraction, measurementKey } from '@/domain/clinical/refraction'
import RefractionStep from '@/pages/consultations/RefractionStep.vue'

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper)
  return wrapper
}

afterEach(() => {
  while (wrappers.length > 0) wrappers.pop()?.unmount()
  vi.useRealTimers()
})

describe('TextField : visibilité du mot de passe et CapsLock', () => {
  it('bascule le type password/text sur clic et réinitialise le masquage quand le champ est vidé', async () => {
    const wrapper = track(
      mount(TextField, {
        props: { label: 'Mot de passe', type: 'password', modelValue: 'secret' },
      }),
    )
    const input = wrapper.get('input')
    const toggle = wrapper.get('button[type="button"]')

    expect(input.attributes('type')).toBe('password')
    expect(toggle.attributes('aria-pressed')).toBe('false')
    expect(toggle.text()).toContain('Révéler le mot de passe')

    await toggle.trigger('click')
    expect(input.attributes('type')).toBe('text')
    expect(toggle.attributes('aria-pressed')).toBe('true')
    expect(toggle.text()).toContain('Masquer le mot de passe')

    await wrapper.setProps({ modelValue: '' })
    expect(input.attributes('type')).toBe('password')
    expect(toggle.attributes('aria-pressed')).toBe('false')
  })

  it('affiche un avis discret quand Verr. Maj est activé sur un champ mot de passe', async () => {
    const wrapper = track(
      mount(TextField, {
        props: { label: 'Mot de passe', type: 'password', modelValue: '' },
      }),
    )
    const input = wrapper.get('input')
    const event = new KeyboardEvent('keydown', { key: 'A', bubbles: true })
    Object.defineProperty(event, 'getModifierState', {
      value: (key: string) => key === 'CapsLock',
    })
    input.element.dispatchEvent(event)
    await flushPromises()

    expect(wrapper.text()).toContain('Touche Verr. Maj activée.')
  })
})

describe('PaginationControls : sauts de page numérotés', () => {
  it('n’affiche pas de numéros de page quand il y a 3 pages au plus', () => {
    const wrapper = track(
      mount(PaginationControls, {
        props: { currentPage: 2, lastPage: 3, total: 30 },
      }),
    )
    expect(wrapper.findAll('button')).toHaveLength(2)
  })

  it('affiche une fenêtre compacte avec ellipses dès 4 pages et émet la page choisie', async () => {
    const wrapper = track(
      mount(PaginationControls, {
        props: { currentPage: 4, lastPage: 8, total: 160, unit: 'patients' },
      }),
    )
    const numbered = wrapper.findAll('button[aria-label^="Page "]').map((btn) => btn.text().trim())
    expect(numbered).toEqual(['1', '3', '4', '5', '8'])
    expect(wrapper.get('button[aria-current="page"]').text().trim()).toBe('4')

    await wrapper.get('button[aria-label="Page 8"]').trigger('click')
    expect(wrapper.emitted('page')).toEqual([[8]])
  })
})

describe('CashChangeHelper : aide locale au comptoir en FCFA', () => {
  it('calcule la monnaie à rendre ou le manque sans vocabulaire interdit', async () => {
    const wrapper = track(mount(CashChangeHelper, { props: { due: 15000 } }))

    const input = wrapper.get('input')
    await input.setValue('20000')
    await flushPromises()

    expect(wrapper.get('[role="status"]').text()).toMatch(/Monnaie à rendre\s*:\s*5\s*000\s*FCFA/)
    expect(wrapper.text()).not.toMatch(/payée?|soldée?|acquittée?|gratuit/i)

    await input.setValue('12500')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toMatch(/Manque\s*:\s*2\s*500\s*FCFA/)

    const exactButton = wrapper.findAll('button').find((b) => b.text().includes('Compte exact'))
    expect(exactButton).toBeDefined()
    await exactButton!.trigger('click')
    expect(wrapper.get('[role="status"]').text()).toMatch(/Monnaie à rendre\s*:\s*0\s*FCFA/)
  })
})

describe('ComboboxField : bouton vider et présélection optionnelle', () => {
  const OPTIONS: ComboboxOption[] = [
    { value: 'P1', label: 'NGONO Paul' },
    { value: 'P2', label: 'NGOH Claire' },
  ]

  it('affiche un bouton pour vider la saisie et présélectionne le premier résultat quand highlightFirst est actif', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const wrapper = track(
      mount(ComboboxField, {
        attachTo: document.body,
        props: {
          label: 'Patient',
          modelValue: null,
          highlightFirst: true,
          search: () => Promise.resolve(OPTIONS),
        },
      }),
    )

    const input = wrapper.get('input')
    await input.setValue('ng')
    vi.advanceTimersByTime(200)
    await flushPromises()

    expect(input.attributes('aria-activedescendant')).toBeDefined()
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('update:modelValue')).toEqual([['P1']])

    await wrapper.setProps({ modelValue: 'P1', selectedLabel: 'NGONO Paul' })
    const clearBtn = wrapper.findAll('button').find((b) => b.text().includes('Vider la sélection'))
    expect(clearBtn).toBeDefined()
    await clearBtn!.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([null])
    expect((input.element as HTMLInputElement).value).toBe('')
  })
})

describe('RefractionStep : copie OD → OG explicite uniquement', () => {
  it('ne recopie jamais OD vers OG automatiquement, et ne copie que sur clic explicite', async () => {
    let seq = 0
    const draft = blankRefraction(() => `01ARZ3NDEKTSV4RRFFQ69G5FA${seq++}`)
    const odKey = measurementKey('SUBJECTIVE', 'OD')
    const odCell = draft.cells[odKey]!
    draft.cells[odKey] = {
      ...odCell,
      sphere: '-1,25',
      cylinder: '-0,50',
      axis: '90',
      addition: '+1,50',
    }
    const wrapper = track(
      mount(RefractionStep, {
        props: {
          modelValue: draft,
          errors: {},
        },
      }),
    )

    // Avant tout clic, OG reste vide (jamais de copie silencieuse).
    expect(draft.cells[measurementKey('SUBJECTIVE', 'OG')]?.sphere).toBe('')

    const copyBtn = wrapper
      .findAll('button')
      .find((btn) => btn.attributes('aria-label')?.includes('Réfraction subjective'))
    expect(copyBtn).toBeDefined()
    await copyBtn!.trigger('click')

    const emitted = wrapper.emitted('update:modelValue')
    expect(emitted).toBeDefined()
    const updated = emitted![0]![0] as typeof draft
    expect(updated.cells[measurementKey('SUBJECTIVE', 'OG')]).toMatchObject({
      sphere: '-1,25',
      cylinder: '-0,50',
      axis: '90',
      addition: '+1,50',
    })
    expect(wrapper.text()).toContain('vérifiez OG avant d’enregistrer')
  })
})
