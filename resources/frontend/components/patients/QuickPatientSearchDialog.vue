<script setup lang="ts">
/**
 * Accès rapide à un dossier patient depuis l'en-tête (fichier 04 : recherche rapide administrative
 * dans l'en-tête, zéro donnée clinique). Le `<dialog>` n'est monté qu'à la première ouverture (comme
 * `HelpLauncher`), évitant toute interférence avec les boîtes de dialogue des écrans.
 * Raccourcis : Ctrl+K (ou Cmd+K) partout, et `/` hors champ de saisie et hors autre boîte ouverte.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import { searchPatients } from '@/app/services/patients'
import { canOnScreen, moduleOpenOnScreen, session } from '@/app/session'
import ComboboxField, {
  type ComboboxOption,
  type ComboboxSearchResult,
} from '@/components/form/ComboboxField.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import type { PatientSummary } from '@/domain/contracts/generated'
import { patientDisplayName } from '@/domain/patients/identity'

const router = useRouter()
const uid = useId()
const titleId = `${uid}-titre`
const comboboxId = `${uid}-champ`

const trigger = ref<{ $el: HTMLElement } | null>(null)
const dialog = ref<HTMLDialogElement | null>(null)
const combobox = ref<{ reset: (opts?: { focus?: boolean }) => void; focus: () => void } | null>(
  null,
)

const open = ref(false)
const mounted = ref(false)
const selectedId = ref<string | null>(null)
let opener: HTMLElement | null = null
let pressedOnBackdrop = false

const canCreatePatient = computed(
  () =>
    canOnScreen('patient.create') && (session.status === 'local' || moduleOpenOnScreen('patients')),
)

const triggerAttributes = computed(() => ({
  'aria-haspopup': 'dialog',
  'aria-expanded': open.value ? 'true' : 'false',
  'aria-keyshortcuts': 'Control+K /',
  'aria-label': 'Accès rapide à un dossier patient (Ctrl+K)',
}))

function formatOption(patient: PatientSummary): ComboboxOption {
  const identity = patientDisplayName(patient.last_name, patient.first_names)
  const details = [patient.record_number, patient.phone_primary].filter(Boolean).join(' · ')
  return {
    value: patient.id,
    label: identity,
    ...(details === '' ? {} : { description: details }),
  }
}

async function search(query: string): Promise<ComboboxSearchResult> {
  const outcome = await searchPatients(query, 1, { includeLocal: true, perPage: 10 })
  const options = outcome.data.data.map(formatOption)
  if (!outcome.live) {
    return {
      options,
      notice: 'Serveur injoignable : seuls les dossiers présents sur ce poste sont interrogés.',
    }
  }
  return options
}

function triggerElement(): HTMLElement | null {
  return trigger.value?.$el ?? null
}

function focusedElement(): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && active !== document.body ? active : null
}

async function show(origin: HTMLElement | null): Promise<void> {
  opener = origin ?? triggerElement()
  if (!mounted.value) {
    mounted.value = true
    await nextTick()
  }
  const element = dialog.value
  if (element === null) return
  selectedId.value = null
  open.value = true
  if (!element.open) {
    try {
      if (typeof element.showModal === 'function') element.showModal()
      else element.setAttribute('open', '')
    } catch {
      element.setAttribute('open', '')
    }
  }
  await nextTick()
  combobox.value?.reset({ focus: true })
  combobox.value?.focus()
}

function settle(restoreFocus = true): void {
  if (!open.value) return
  open.value = false
  const target = opener !== null && opener.isConnected ? opener : triggerElement()
  opener = null
  if (restoreFocus) target?.focus()
}

function hide(restoreFocus = true): void {
  const element = dialog.value
  if (element !== null && element.open) {
    if (typeof element.close === 'function') element.close()
    else element.removeAttribute('open')
  }
  settle(restoreFocus)
}

function onCancel(event: Event): void {
  event.preventDefault()
  hide(true)
}

function onNativeClose(): void {
  if (dialog.value?.open === true) return
  settle(true)
}

function onDialogPointerDown(event: Event): void {
  pressedOnBackdrop = event.target === dialog.value
}

function onDialogClick(event: MouseEvent): void {
  const onBackdrop = pressedOnBackdrop && event.target === dialog.value
  pressedOnBackdrop = false
  if (onBackdrop) hide(true)
}

async function onSelect(option: ComboboxOption | null): Promise<void> {
  if (option === null) return
  hide(false)
  await router.push({ name: 'patient', params: { id: option.value } })
}

function onLinkClick(event: MouseEvent): void {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  hide(false)
}

const TYPING_FIELD =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"], [role="combobox"]'

function isTypingField(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TYPING_FIELD) !== null
}

function anotherDialogIsOpen(): boolean {
  return Array.from(document.querySelectorAll('dialog[open]')).some(
    (other) => other !== dialog.value,
  )
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.repeat || event.isComposing) return
  const ctrlK = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k'
  const slash =
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    event.key === '/' &&
    !isTypingField(event.target)
  if (!ctrlK && !slash) return
  if (anotherDialogIsOpen()) return
  event.preventDefault()
  if (open.value) hide(true)
  else void show(focusedElement())
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <AppButton
    ref="trigger"
    variant="ghost"
    v-bind="triggerAttributes"
    @click="open ? hide(true) : show(triggerElement())"
  >
    <AppIcon name="search" :size="18" />
    <span>Accès dossier</span>
    <kbd
      aria-hidden="true"
      class="hidden rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-xs font-medium text-muted lg:inline"
      >Ctrl+K</kbd
    >
  </AppButton>

  <dialog
    v-if="mounted"
    ref="dialog"
    data-quick-patient-search
    :aria-labelledby="titleId"
    tabindex="-1"
    class="m-auto w-[min(36rem,calc(100vw-2rem))] overflow-visible rounded-2xl border border-line bg-surface p-0 text-ink shadow-raised backdrop:bg-ink/40"
    @cancel="onCancel"
    @close="onNativeClose"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick"
  >
    <div v-if="open" class="space-y-4 p-5 sm:p-6">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 :id="titleId" class="text-lg font-semibold text-ink">Accès rapide à un dossier</h2>
          <p class="text-sm text-muted">
            Nom, prénom, téléphone ou numéro de dossier (identité administrative uniquement).
          </p>
        </div>
        <AppButton variant="secondary" class="shrink-0" @click="hide(true)">
          <AppIcon name="x" :size="18" />Fermer
        </AppButton>
      </div>

      <ComboboxField
        ref="combobox"
        v-model="selectedId"
        label="Patient à ouvrir"
        :control-id="comboboxId"
        :search="search"
        highlight-first
        placeholder="Ex. NGONO, 677… ou EE-2026-…"
        hint="Flèches haut/bas puis Entrée pour ouvrir le dossier."
        @select="onSelect"
      />

      <div class="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
        <RouterLink
          :to="{ name: 'patients' }"
          class="text-link inline-flex min-h-11 items-center gap-2 text-sm font-medium"
          @click="onLinkClick"
        >
          <AppIcon name="users" :size="16" class="text-gold" />
          <span>Ouvrir la liste complète des patients</span>
        </RouterLink>
        <RouterLink
          v-if="canCreatePatient"
          :to="{ name: 'patient-nouveau' }"
          class="text-link inline-flex min-h-11 items-center gap-2 text-sm font-medium"
          @click="onLinkClick"
        >
          <AppIcon name="user-plus" :size="16" class="text-gold" />
          <span>Nouveau patient</span>
        </RouterLink>
      </div>
    </div>
  </dialog>
</template>
