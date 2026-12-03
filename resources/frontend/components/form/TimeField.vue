<script setup lang="ts">
/**
 * Heure locale du cabinet : saisie « HH:MM », « HHhMM » ou 4 chiffres « 0930 » lue par
 * `parseClockTime` à la sortie du champ ou à Entrée ; une heure impossible (25:00, 09:75) est
 * refusée. Vide → null. `commit()` est exposé pour qu'un formulaire lise le champ avant son envoi,
 * et un sélecteur natif éphémère s'ouvre sur le bouton d'horloge sans laisser de champ non étiqueté.
 */
import { onBeforeUnmount, ref, watch } from 'vue'

import AppIcon from '@/components/ui/AppIcon.vue'
import { parseClockTime } from '@/domain/agenda/agenda'

import { controlClasses } from './classes'
import FieldShell from './FieldShell.vue'

const props = withDefaults(
  defineProps<{
    label: string
    /** Heure canonique « HH:MM » ou null. */
    modelValue: string | null
    hint?: string
    error?: string | null
    required?: boolean
    disabled?: boolean
    controlId?: string | undefined
    placeholder?: string
  }>(),
  {
    hint: 'Format HH:MM (par exemple 09:30)',
    error: null,
    required: false,
    disabled: false,
    controlId: undefined,
    placeholder: 'HH:MM',
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null]; invalid: [rule: string] }>()

const text = ref(props.modelValue ?? '')
const localError = ref<string | null>(null)
const pickerTrigger = ref<HTMLButtonElement | null>(null)
let transientPicker: HTMLInputElement | null = null

watch(
  () => props.modelValue,
  (value) => {
    if (value !== null) {
      localError.value = null
      text.value = value
    } else if (localError.value === null) {
      text.value = ''
    }
  },
)

function clearParentValue(): void {
  if (props.modelValue !== null) emit('update:modelValue', null)
}

/** Lit la saisie ; rend false si elle est refusée (le message est alors affiché). */
function commit(): boolean {
  const parsed = parseClockTime(text.value)
  if (!parsed.ok) {
    localError.value = parsed.error
    emit('invalid', 'time.format')
    clearParentValue()
    return false
  }
  if (parsed.time === null && props.required) {
    localError.value = 'Ce champ est obligatoire.'
    emit('invalid', 'required')
    clearParentValue()
    return false
  }
  localError.value = null
  text.value = parsed.time ?? ''
  if (parsed.time !== props.modelValue) emit('update:modelValue', parsed.time)
  return true
}

function cleanupTransientPicker(): void {
  if (transientPicker === null) return
  transientPicker.remove()
  transientPicker = null
}

function applyNativeTime(raw: string): void {
  const trimmed = raw.trim().slice(0, 5)
  text.value = trimmed
  commit()
}

/**
 * Ouvre le sélecteur d'heure natif via un `<input type="time">` éphémère monté hors du formulaire
 * (`document.body`) et aussitôt retiré, sans perturber la navigation clavier dans `<main>`.
 */
function openNativePicker(): void {
  if (props.disabled) return
  cleanupTransientPicker()
  const picker = document.createElement('input')
  picker.type = 'time'
  picker.tabIndex = -1
  picker.setAttribute('aria-hidden', 'true')
  picker.value = props.modelValue ?? ''
  const rect = pickerTrigger.value?.getBoundingClientRect()
  picker.style.position = 'fixed'
  picker.style.left = `${Math.round(rect?.left ?? 0)}px`
  picker.style.top = `${Math.round(rect?.bottom ?? 0)}px`
  picker.style.width = '1px'
  picker.style.height = '1px'
  picker.style.opacity = '0'
  picker.style.pointerEvents = 'none'
  picker.addEventListener(
    'change',
    () => {
      applyNativeTime(picker.value)
      cleanupTransientPicker()
    },
    { once: true },
  )
  picker.addEventListener('cancel', cleanupTransientPicker, { once: true })
  picker.addEventListener('blur', cleanupTransientPicker, { once: true })
  document.body.append(picker)
  transientPicker = picker
  try {
    if (typeof picker.showPicker === 'function') {
      picker.showPicker()
      return
    }
  } catch {
    // Repli si le navigateur refuse showPicker hors geste direct ou en environnement de test.
  }
  picker.click()
}

onBeforeUnmount(cleanupTransientPicker)

defineExpose({ commit })
</script>

<template>
  <FieldShell
    v-slot="{ id, describedBy, invalid }"
    :label="props.label"
    :hint="props.hint"
    :error="props.error ?? localError"
    :required="props.required"
    :control-id="props.controlId"
  >
    <div class="relative">
      <input
        :id="id"
        v-model="text"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        :placeholder="props.placeholder"
        :required="props.required"
        :disabled="props.disabled"
        :aria-invalid="invalid ? 'true' : undefined"
        :aria-describedby="describedBy"
        :class="controlClasses(invalid, props.disabled ? 'tabular-nums' : 'pr-12 tabular-nums')"
        @blur="commit"
        @keydown.enter="commit"
      />
      <button
        v-if="!props.disabled"
        ref="pickerTrigger"
        type="button"
        tabindex="-1"
        aria-label="Choisir au cadran"
        title="Choisir au cadran"
        class="absolute inset-y-0 right-0 flex min-h-11 min-w-11 items-center justify-center rounded-r-lg text-muted transition-colors hover:text-primary"
        @mousedown.prevent
        @click="openNativePicker"
      >
        <AppIcon name="clock" :size="18" />
        <span class="sr-only">Choisir au cadran</span>
      </button>
    </div>
  </FieldShell>
</template>
