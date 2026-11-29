<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import AppIcon from '@/components/ui/AppIcon.vue'

import { controlClasses } from './classes'
import FieldShell from './FieldShell.vue'

/**
 * Champ texte : la valeur saisie est conservée telle quelle ; la validation vient des règles.
 * `icon` (nom d'une icône d'`AppIcon`) pose une icône décorative au début du champ (téléphone,
 * recherche) : elle ne remplace jamais le libellé. Pour un mot de passe (`type="password"`), un
 * bouton accessible permet d'afficher/masquer la saisie et un repère discret signale Verr. Maj.
 */
const props = withDefaults(
  defineProps<{
    label: string
    modelValue: string
    hint?: string | undefined
    error?: string | null
    required?: boolean
    disabled?: boolean
    type?: 'text' | 'password' | 'email' | 'tel' | 'search'
    autocomplete?: string
    inputmode?: 'text' | 'numeric' | 'decimal' | 'tel' | 'email' | 'search'
    placeholder?: string | undefined
    maxlength?: number | undefined
    hideLabel?: boolean
    controlId?: string | undefined
    icon?: string | undefined
  }>(),
  {
    hint: undefined,
    error: null,
    required: false,
    disabled: false,
    type: 'text',
    autocomplete: 'off',
    inputmode: 'text',
    placeholder: undefined,
    maxlength: undefined,
    hideLabel: false,
    controlId: undefined,
    icon: undefined,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: string]; blur: [] }>()

const inputRef = ref<HTMLInputElement | null>(null)
const isPassword = computed(() => props.type === 'password')
const revealed = ref(false)
const capsLock = ref(false)

watch(
  () => [props.type, props.disabled, props.modelValue] as const,
  ([type, disabled, value]) => {
    if (type !== 'password' || disabled || value === '') {
      revealed.value = false
    }
    if (type !== 'password' || disabled) {
      capsLock.value = false
    }
  },
)

const effectiveType = computed(() =>
  isPassword.value ? (revealed.value ? 'text' : 'password') : props.type,
)

const extraClasses = computed(() => {
  const parts = ['peer']
  if (props.icon) parts.push('pl-10')
  if (isPassword.value) parts.push('pr-12')
  return parts.join(' ')
})

function onKeyState(event: KeyboardEvent): void {
  if (!isPassword.value) return
  capsLock.value =
    typeof event.getModifierState === 'function' && event.getModifierState('CapsLock')
}

function onBlur(): void {
  capsLock.value = false
  emit('blur')
}

function toggleReveal(): void {
  if (!isPassword.value || props.disabled) return
  revealed.value = !revealed.value
}

function focus(): void {
  inputRef.value?.focus()
}

defineExpose({ focus })
</script>

<template>
  <FieldShell
    v-slot="{ id, describedBy, invalid }"
    :label="props.label"
    :hint="props.hint"
    :error="props.error"
    :required="props.required"
    :hide-label="props.hideLabel"
    :control-id="props.controlId"
  >
    <div class="relative">
      <input
        :id="id"
        ref="inputRef"
        :value="props.modelValue"
        :type="effectiveType"
        :autocomplete="props.autocomplete"
        :inputmode="props.inputmode"
        :placeholder="props.placeholder"
        :maxlength="props.maxlength"
        :required="props.required"
        :disabled="props.disabled"
        :aria-invalid="invalid ? 'true' : undefined"
        :aria-describedby="describedBy"
        :class="controlClasses(invalid, extraClasses)"
        @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
        @keydown="onKeyState"
        @keyup="onKeyState"
        @blur="onBlur"
      />
      <AppIcon
        v-if="props.icon"
        :name="props.icon"
        :size="18"
        class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted peer-disabled:text-disabled-ink"
      />
      <button
        v-if="isPassword"
        type="button"
        :disabled="props.disabled"
        :aria-pressed="revealed ? 'true' : 'false'"
        :aria-label="revealed ? 'Masquer le mot de passe' : 'Révéler le mot de passe'"
        :title="revealed ? 'Masquer le mot de passe' : 'Révéler le mot de passe'"
        class="absolute inset-y-0 right-0 flex min-h-11 min-w-11 items-center justify-center rounded-r-lg text-muted transition-colors hover:text-primary disabled:cursor-not-allowed disabled:text-disabled-ink"
        @mousedown.prevent
        @click="toggleReveal"
      >
        <AppIcon :name="revealed ? 'eye-off' : 'eye'" :size="18" />
        <span class="sr-only">{{
          revealed ? 'Masquer le mot de passe' : 'Révéler le mot de passe'
        }}</span>
      </button>
    </div>
    <p
      v-if="isPassword && capsLock"
      role="status"
      class="mt-1 flex items-center gap-1.5 text-sm font-medium text-warning"
    >
      <AppIcon name="alert" :size="16" />
      <span>Touche Verr. Maj activée.</span>
    </p>
  </FieldShell>
</template>
