<script setup lang="ts">
/**
 * Étape « Réfraction » (C02 ; DP §6 et §7 ; fichier 02) : trois mesures DISTINCTES, jamais fusionnées —
 * autoréfracteur, réfraction objective, réfraction subjective (avec addition) — pour OD et OG, puis les
 * amétropies (choix du professionnel : aucune n'est déduite des chiffres) et les observations libres.
 *
 * - Une case vide est « non mesuré », jamais zéro ; « 0,00 » est une valeur. La virgule française est admise ;
 *   plus de deux décimales sont refusées, jamais arrondies. L'axe est un entier de 0 à 180 degrés.
 * - Aucune mesure n'est recopiée d'un œil à l'autre, d'un stade à l'autre ni vers une prescription, et un cylindre
 *   positif n'est jamais transposé. Un pas inhabituel (hors multiple de 0,25) ou un cylindre sans axe sont
 *   SIGNALÉS sous le tableau, sans bloquer l'enregistrement.
 * - L'écart pupillaire (DP) du ticket de l'autoréfracteur se saisit ICI, sous son tableau, comme sur le
 *   ticket. Il appartient pourtant au centrage : c'est l'écart total de l'étape « Centrage » (même champ), que
 *   l'écran enregistre avec la réfraction ; aucune valeur monoculaire n'en est déduite.
 * Le formulaire est tenu par l'écran ; ce composant affiche les erreurs reçues par identifiant de contrôle.
 */
import { computed, ref, watch } from 'vue'

import ClinicalHint from '@/components/clinical/ClinicalHint.vue'
import MeasureField from '@/components/clinical/MeasureField.vue'
import OpticalTable, {
  type OpticalColumn,
  type OpticalMeasures,
} from '@/components/clinical/OpticalTable.vue'
import QuickChoices from '@/components/clinical/QuickChoices.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import SectionCard from '@/components/layout/SectionCard.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import { CONTROL_IDS } from '@/domain/clinical/controls'
import { TEXT_MAX_LENGTH } from '@/domain/clinical/fields'
import { EYE_SHORT_LABELS, STAGE_LABELS } from '@/domain/clinical/labels'
import {
  type MeasureCell,
  measurementKey,
  REFRACTION_EYES,
  REFRACTION_STAGES,
  type RefractionDraft,
  type RefractionEye,
  type RefractionStage,
  stepNotices,
} from '@/domain/clinical/refraction'

import TermChecklist from './TermChecklist.vue'

const model = defineModel<RefractionDraft>({ required: true })
const props = withDefaults(
  defineProps<{
    errors: Readonly<Record<string, string>>
    disabled?: boolean
    /** Écart pupillaire total du centrage (texte saisi) ; absent : le champ n'est pas proposé ici. */
    pd?: string | undefined
  }>(),
  { disabled: false, pd: undefined },
)

const emit = defineEmits<{ 'update:pd': [value: string] }>()

type Field = 'sphere' | 'cylinder' | 'axis' | 'addition'

const BASE_COLUMNS: OpticalColumn[] = [
  { key: 'sphere', label: 'Sphère', unit: 'D' },
  { key: 'cylinder', label: 'Cylindre', unit: 'D' },
  { key: 'axis', label: 'Axe', unit: '°' },
]
const SUBJECTIVE_COLUMNS: OpticalColumn[] = [
  ...BASE_COLUMNS,
  { key: 'addition', label: 'Addition', unit: 'D' },
]

const FIELD_LABELS: Readonly<Record<Field, string>> = {
  sphere: 'Sphère',
  cylinder: 'Cylindre',
  axis: 'Axe',
  addition: 'Addition',
}

const AXIS_CHIPS = ['0', '45', '90', '135', '180'] as const
const ADDITION_CHIPS = [
  '+1,00',
  '+1,25',
  '+1,50',
  '+1,75',
  '+2,00',
  '+2,25',
  '+2,50',
  '+2,75',
  '+3,00',
] as const

const HINTS: Record<RefractionStage, string> = {
  AUTOREFRACTOR:
    'Ticket de l’autoréfracteur : reportez les valeurs moyennes (AVG) de R (OD) puis L (OG).',
  OBJECTIVE: 'Réfraction objective (skiascopie / sans l’avis du patient).',
  SUBJECTIVE: 'Réfraction subjective, avec addition.',
}

function columns(stage: RefractionStage): OpticalColumn[] {
  return stage === 'SUBJECTIVE' ? SUBJECTIVE_COLUMNS : BASE_COLUMNS
}

function fieldsOf(stage: RefractionStage): readonly Field[] {
  return stage === 'SUBJECTIVE'
    ? (['sphere', 'cylinder', 'axis', 'addition'] as const)
    : (['sphere', 'cylinder', 'axis'] as const)
}

function cellOf(stage: RefractionStage, eye: RefractionEye): MeasureCell | undefined {
  return model.value.cells[measurementKey(stage, eye)]
}

function valueOf(stage: RefractionStage, eye: RefractionEye, field: Field): string {
  return cellOf(stage, eye)?.[field] ?? ''
}

function controlId(stage: RefractionStage, eye: RefractionEye, field: Field): string {
  return CONTROL_IDS.measure(stage, eye, field)
}

function measures(stage: RefractionStage): OpticalMeasures {
  const result: Record<string, Record<string, string>> = {}
  for (const eye of REFRACTION_EYES) {
    result[eye] = {
      sphere: valueOf(stage, eye, 'sphere'),
      cylinder: valueOf(stage, eye, 'cylinder'),
      axis: valueOf(stage, eye, 'axis'),
      addition: valueOf(stage, eye, 'addition'),
    }
  }
  return result
}

function errorsOf(stage: RefractionStage): Record<string, string> {
  const result: Record<string, string> = {}
  for (const eye of REFRACTION_EYES) {
    for (const field of ['sphere', 'cylinder', 'axis', 'addition'] as const) {
      const message = props.errors[controlId(stage, eye, field)]
      if (message !== undefined) result[`${eye}.${field}`] = message
    }
  }
  return result
}

function setValue(stage: RefractionStage, eye: RefractionEye, field: Field, value: string): void {
  const key = measurementKey(stage, eye)
  const cell = model.value.cells[key]
  if (cell === undefined) return
  model.value = {
    ...model.value,
    cells: { ...model.value.cells, [key]: { ...cell, [field]: value } },
  }
}

function notices(stage: RefractionStage): { eye: RefractionEye; text: string }[] {
  const found: { eye: RefractionEye; text: string }[] = []
  for (const eye of REFRACTION_EYES) {
    const cell = cellOf(stage, eye)
    if (cell === undefined) continue
    for (const text of stepNotices(cell, stage)) found.push({ eye, text })
  }
  return found
}

function hasStageValues(stage: RefractionStage): boolean {
  return REFRACTION_EYES.some((eye) => {
    const cell = cellOf(stage, eye)
    if (cell === undefined) return false
    return fieldsOf(stage).some((field) => cell[field].trim() !== '')
  })
}

function hasStageErrors(stage: RefractionStage): boolean {
  return Object.keys(errorsOf(stage)).length > 0
}

/** La réfraction objective reste repliée tant qu'elle est vide (toujours présente dans le DOM). */
const objectiveOpen = ref(hasStageValues('OBJECTIVE') || hasStageErrors('OBJECTIVE'))
watch(
  () => hasStageValues('OBJECTIVE') || hasStageErrors('OBJECTIVE'),
  (needed) => {
    if (needed) objectiveOpen.value = true
  },
)

const copiedNotice = ref<{ stage: RefractionStage; message: string } | null>(null)

function hasOdValues(stage: RefractionStage): boolean {
  const od = cellOf(stage, 'OD')
  if (od === undefined) return false
  return [od.sphere, od.cylinder, od.axis, stage === 'SUBJECTIVE' ? od.addition : ''].some(
    (v) => v.trim() !== '',
  )
}

/** Copie explicite (uniquement sur clic) des mesures OD vers OG pour un stade précis. */
function copyOdToOg(stage: RefractionStage): void {
  const od = cellOf(stage, 'OD')
  const ogKey = measurementKey(stage, 'OG')
  const og = model.value.cells[ogKey]
  if (od === undefined || og === undefined) return
  model.value = {
    ...model.value,
    cells: {
      ...model.value.cells,
      [ogKey]: {
        ...og,
        sphere: od.sphere,
        cylinder: od.cylinder,
        axis: od.axis,
        addition: stage === 'SUBJECTIVE' ? od.addition : og.addition,
      },
    },
  }
  copiedNotice.value = {
    stage,
    message: `Valeurs OD copiées vers OG (${STAGE_LABELS[stage]}) : vérifiez OG avant d’enregistrer.`,
  }
}

/** Copie explicite (uniquement sur clic) de l'autoréfracteur ou de l'objective vers la subjective. */
function copyStageToSubjective(source: 'AUTOREFRACTOR' | 'OBJECTIVE'): void {
  const nextCells = { ...model.value.cells }
  for (const eye of REFRACTION_EYES) {
    const from = cellOf(source, eye)
    const targetKey = measurementKey('SUBJECTIVE', eye)
    const target = nextCells[targetKey]
    if (from === undefined || target === undefined) continue
    nextCells[targetKey] = {
      ...target,
      sphere: from.sphere,
      cylinder: from.cylinder,
      axis: from.axis,
    }
  }
  model.value = { ...model.value, cells: nextCells }
  copiedNotice.value = {
    stage: 'SUBJECTIVE',
    message: `Valeurs de « ${STAGE_LABELS[source]} » reprises dans la réfraction subjective : ajustez avant d’enregistrer.`,
  }
}

// --- Réglages rapides exacts (en centièmes entiers, jamais en flottant) et touche Entrée ----------

const focusedCell = ref<{ stage: RefractionStage; eye: RefractionEye; field: Field } | null>(null)

function trackCellFocus(stage: RefractionStage, event: FocusEvent): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  for (const eye of REFRACTION_EYES) {
    for (const field of fieldsOf(stage)) {
      if (controlId(stage, eye, field) === target.id) {
        focusedCell.value = { stage, eye, field }
        return
      }
    }
  }
}

/** Parse une valeur dioptrique en centièmes entiers exacts ; vide → 0 ; invalide → null. */
function parseHundredths(raw: string): number | null {
  const trimmed = raw.trim().replace('−', '-').replace(',', '.')
  if (trimmed === '') return 0
  const match = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed)
  if (match === null) return null
  const sign = match[1] === '-' ? -1 : 1
  const whole = Number(match[2])
  const fracRaw = match[3] ?? ''
  const frac =
    fracRaw.length === 0 ? 0 : fracRaw.length === 1 ? Number(fracRaw) * 10 : Number(fracRaw)
  return sign * (whole * 100 + frac)
}

function formatHundredths(hundredths: number): string {
  if (hundredths === 0) return '0,00'
  const sign = hundredths > 0 ? '+' : '-'
  const abs = Math.abs(hundredths)
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${sign}${whole},${frac}`
}

function stepFocusedDiopter(deltaHundredths: number): void {
  const cell = focusedCell.value
  if (cell === null || cell.field === 'axis') return
  const current = parseHundredths(valueOf(cell.stage, cell.eye, cell.field))
  if (current === null) return
  const min = cell.field === 'addition' ? 0 : -3000
  const max = cell.field === 'addition' ? 600 : 3000
  const clamped = Math.max(min, Math.min(max, current + deltaHundredths))
  setValue(cell.stage, cell.eye, cell.field, formatHundredths(clamped))
}

function setFocusedValue(value: string): void {
  const cell = focusedCell.value
  if (cell === null) return
  setValue(cell.stage, cell.eye, cell.field, value)
}

function pickAddition(value: string): void {
  const cell = focusedCell.value
  if (cell !== null && cell.stage === 'SUBJECTIVE' && cell.field === 'addition') {
    setValue('SUBJECTIVE', cell.eye, 'addition', value)
    return
  }
  const nextCells = { ...model.value.cells }
  for (const eye of REFRACTION_EYES) {
    const key = measurementKey('SUBJECTIVE', eye)
    const entry = nextCells[key]
    if (entry !== undefined) nextCells[key] = { ...entry, addition: value }
  }
  model.value = { ...model.value, cells: nextCells }
}

const additionLegend = computed(() => {
  const cell = focusedCell.value
  if (cell !== null && cell.stage === 'SUBJECTIVE' && cell.field === 'addition') {
    return `Addition rapide : touchez pour remplir ${EYE_SHORT_LABELS[cell.eye]}`
  }
  return 'Addition rapide : touchez pour remplir OD et OG (ou touchez une case d’addition pour un seul œil)'
})

/** Entrée dans une case du tableau passe à la case suivante au lieu de soumettre le formulaire. */
function onTableKeydown(stage: RefractionStage, event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const order: string[] = []
  for (const eye of REFRACTION_EYES) {
    for (const field of fieldsOf(stage)) {
      order.push(controlId(stage, eye, field))
    }
  }
  const idx = order.indexOf(target.id)
  if (idx === -1) return
  event.preventDefault()
  const nextId = order[idx + 1]
  if (nextId !== undefined) document.getElementById(nextId)?.focus()
}

function error(id: string): string | null {
  return props.errors[id] ?? null
}
</script>

<template>
  <div class="space-y-5">
    <ClinicalHint>
      Trois mesures distinctes, jamais fusionnées. Une case vide est « non mesuré » ; « 0,00 » est
      une valeur. Touche Entrée dans un tableau : passe à la case suivante.
    </ClinicalHint>

    <template v-for="stage in REFRACTION_STAGES" :key="stage">
      <details
        v-if="stage === 'OBJECTIVE'"
        :open="objectiveOpen"
        class="group rounded-xl border border-line bg-canvas p-3 sm:p-4"
        @toggle="objectiveOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary
          class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-base font-semibold text-ink hover:text-primary"
        >
          <span class="flex flex-wrap items-center gap-2">
            <span>{{ STAGE_LABELS.OBJECTIVE }}</span>
            <span
              v-if="hasStageValues('OBJECTIVE')"
              class="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent"
              >Renseignée</span
            >
            <span v-else class="text-sm font-normal text-muted"
              >(facultative — ouvrir pour saisir)</span
            >
          </span>
          <AppIcon name="chevron-down" :size="18" class="shrink-0 group-open:rotate-180" />
        </summary>
        <section
          class="mt-3 space-y-3"
          @focusin="trackCellFocus('OBJECTIVE', $event)"
          @keydown="onTableKeydown('OBJECTIVE', $event)"
        >
          <OpticalTable
            :caption="STAGE_LABELS.OBJECTIVE"
            :columns="columns('OBJECTIVE')"
            :eyes="REFRACTION_EYES"
            :model-value="measures('OBJECTIVE')"
            :errors="errorsOf('OBJECTIVE')"
          >
            <template #intro>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="max-w-prose text-sm text-muted">{{ HINTS.OBJECTIVE }}</p>
                <AppButton
                  v-if="!props.disabled && hasOdValues('OBJECTIVE')"
                  variant="ghost"
                  :accessible-name="`Copier les valeurs OD vers OG pour ${STAGE_LABELS.OBJECTIVE}`"
                  @click="copyOdToOg('OBJECTIVE')"
                >
                  Copier OD → OG
                </AppButton>
              </div>
              <p
                v-if="copiedNotice?.stage === 'OBJECTIVE'"
                role="status"
                aria-live="polite"
                class="text-sm font-medium text-primary"
              >
                <span aria-hidden="true">✓ </span>{{ copiedNotice.message }}
              </p>
            </template>
            <template #cellule-sphere="cell">
              <MeasureField
                :label="cell.label"
                :model-value="valueOf('OBJECTIVE', cell.eye as RefractionEye, 'sphere')"
                :control-id="controlId('OBJECTIVE', cell.eye as RefractionEye, 'sphere')"
                :error="cell.error"
                :disabled="props.disabled"
                hide-label-wide
                @update:model-value="
                  setValue('OBJECTIVE', cell.eye as RefractionEye, 'sphere', $event)
                "
              />
            </template>
            <template #cellule-cylinder="cell">
              <MeasureField
                :label="cell.label"
                :model-value="valueOf('OBJECTIVE', cell.eye as RefractionEye, 'cylinder')"
                :control-id="controlId('OBJECTIVE', cell.eye as RefractionEye, 'cylinder')"
                :error="cell.error"
                :disabled="props.disabled"
                hide-label-wide
                @update:model-value="
                  setValue('OBJECTIVE', cell.eye as RefractionEye, 'cylinder', $event)
                "
              />
            </template>
            <template #cellule-axis="cell">
              <MeasureField
                :label="cell.label"
                :model-value="valueOf('OBJECTIVE', cell.eye as RefractionEye, 'axis')"
                :control-id="controlId('OBJECTIVE', cell.eye as RefractionEye, 'axis')"
                :error="cell.error"
                :disabled="props.disabled"
                inputmode="numeric"
                :maxlength="3"
                hide-label-wide
                @update:model-value="
                  setValue('OBJECTIVE', cell.eye as RefractionEye, 'axis', $event)
                "
              />
            </template>
          </OpticalTable>

          <div
            v-if="!props.disabled && focusedCell?.stage === 'OBJECTIVE'"
            role="group"
            :aria-label="`Réglage rapide ${EYE_SHORT_LABELS[focusedCell.eye]} ${FIELD_LABELS[focusedCell.field]}`"
            class="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
          >
            <span class="text-sm font-medium text-muted">
              {{ EYE_SHORT_LABELS[focusedCell.eye] }} · {{ FIELD_LABELS[focusedCell.field] }} :
            </span>
            <template v-if="focusedCell.field === 'axis'">
              <button
                v-for="angle in AXIS_CHIPS"
                :key="angle"
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="setFocusedValue(angle)"
              >
                {{ angle }}°
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="stepFocusedDiopter(-50)"
              >
                −0,50
              </button>
              <button
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="stepFocusedDiopter(-25)"
              >
                −0,25
              </button>
              <button
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="setFocusedValue('0,00')"
              >
                0,00
              </button>
              <button
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="stepFocusedDiopter(25)"
              >
                +0,25
              </button>
              <button
                type="button"
                class="inline-flex min-h-11 items-center rounded-full border border-line bg-canvas px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
                @mousedown.prevent
                @click="stepFocusedDiopter(50)"
              >
                +0,50
              </button>
            </template>
          </div>

          <ul
            v-if="notices('OBJECTIVE').length > 0"
            class="space-y-1.5 rounded-lg border border-warning bg-warning-soft px-3 py-2.5 text-sm text-ink"
          >
            <li
              v-for="notice in notices('OBJECTIVE')"
              :key="`${notice.eye}-${notice.text}`"
              class="flex items-start gap-2"
            >
              <AppIcon name="alert" :size="16" class="mt-0.5 text-warning" />
              <span class="min-w-0">
                {{ STAGE_LABELS.OBJECTIVE }}, {{ EYE_SHORT_LABELS[notice.eye] }} · {{ notice.text }}
              </span>
            </li>
          </ul>
        </section>
      </details>

      <section
        v-else
        class="space-y-3"
        @focusin="trackCellFocus(stage, $event)"
        @keydown="onTableKeydown(stage, $event)"
      >
        <OpticalTable
          :caption="STAGE_LABELS[stage]"
          :columns="columns(stage)"
          :eyes="REFRACTION_EYES"
          :model-value="measures(stage)"
          :errors="errorsOf(stage)"
        >
          <template #intro>
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="max-w-prose text-sm text-muted">{{ HINTS[stage] }}</p>
              <div v-if="!props.disabled" class="flex flex-wrap items-center gap-2">
                <AppButton
                  v-if="stage === 'SUBJECTIVE' && hasStageValues('AUTOREFRACTOR')"
                  variant="secondary"
                  @click="copyStageToSubjective('AUTOREFRACTOR')"
                >
                  Reprendre l’autoréfracteur
                </AppButton>
                <AppButton
                  v-if="stage === 'SUBJECTIVE' && hasStageValues('OBJECTIVE')"
                  variant="ghost"
                  @click="copyStageToSubjective('OBJECTIVE')"
                >
                  Reprendre l’objective
                </AppButton>
                <AppButton
                  v-if="hasOdValues(stage)"
                  variant="ghost"
                  :accessible-name="`Copier les valeurs OD vers OG pour ${STAGE_LABELS[stage]}`"
                  @click="copyOdToOg(stage)"
                >
                  Copier OD → OG
                </AppButton>
              </div>
            </div>
            <p
              v-if="copiedNotice?.stage === stage"
              role="status"
              aria-live="polite"
              class="text-sm font-medium text-primary"
            >
              <span aria-hidden="true">✓ </span>{{ copiedNotice.message }}
            </p>
          </template>
          <template #cellule-sphere="cell">
            <MeasureField
              :label="cell.label"
              :model-value="valueOf(stage, cell.eye as RefractionEye, 'sphere')"
              :control-id="controlId(stage, cell.eye as RefractionEye, 'sphere')"
              :error="cell.error"
              :disabled="props.disabled"
              hide-label-wide
              @update:model-value="setValue(stage, cell.eye as RefractionEye, 'sphere', $event)"
            />
          </template>
          <template #cellule-cylinder="cell">
            <MeasureField
              :label="cell.label"
              :model-value="valueOf(stage, cell.eye as RefractionEye, 'cylinder')"
              :control-id="controlId(stage, cell.eye as RefractionEye, 'cylinder')"
              :error="cell.error"
              :disabled="props.disabled"
              hide-label-wide
              @update:model-value="setValue(stage, cell.eye as RefractionEye, 'cylinder', $event)"
            />
          </template>
          <template #cellule-axis="cell">
            <MeasureField
              :label="cell.label"
              :model-value="valueOf(stage, cell.eye as RefractionEye, 'axis')"
              :control-id="controlId(stage, cell.eye as RefractionEye, 'axis')"
              :error="cell.error"
              :disabled="props.disabled"
              inputmode="numeric"
              :maxlength="3"
              hide-label-wide
              @update:model-value="setValue(stage, cell.eye as RefractionEye, 'axis', $event)"
            />
          </template>
          <template #cellule-addition="cell">
            <MeasureField
              :label="cell.label"
              :model-value="valueOf(stage, cell.eye as RefractionEye, 'addition')"
              :control-id="controlId(stage, cell.eye as RefractionEye, 'addition')"
              :error="cell.error"
              :disabled="props.disabled"
              hide-label-wide
              @update:model-value="setValue(stage, cell.eye as RefractionEye, 'addition', $event)"
            />
          </template>
        </OpticalTable>

        <div
          v-if="!props.disabled && focusedCell?.stage === stage"
          role="group"
          :aria-label="`Réglage rapide ${EYE_SHORT_LABELS[focusedCell.eye]} ${FIELD_LABELS[focusedCell.field]}`"
          class="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2"
        >
          <span class="text-sm font-medium text-muted">
            {{ EYE_SHORT_LABELS[focusedCell.eye] }} · {{ FIELD_LABELS[focusedCell.field] }} :
          </span>
          <template v-if="focusedCell.field === 'axis'">
            <button
              v-for="angle in AXIS_CHIPS"
              :key="angle"
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="setFocusedValue(angle)"
            >
              {{ angle }}°
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="stepFocusedDiopter(-50)"
            >
              −0,50
            </button>
            <button
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="stepFocusedDiopter(-25)"
            >
              −0,25
            </button>
            <button
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="setFocusedValue('0,00')"
            >
              0,00
            </button>
            <button
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="stepFocusedDiopter(25)"
            >
              +0,25
            </button>
            <button
              type="button"
              class="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3 text-sm font-semibold tabular-nums text-ink hover:border-gold hover:bg-primary-soft"
              @mousedown.prevent
              @click="stepFocusedDiopter(50)"
            >
              +0,50
            </button>
          </template>
        </div>

        <QuickChoices
          v-if="stage === 'SUBJECTIVE' && !props.disabled"
          :legend="additionLegend"
          :values="ADDITION_CHIPS"
          :disabled="props.disabled"
          @pick="pickAddition"
        />

        <div
          v-if="stage === 'AUTOREFRACTOR' && props.pd !== undefined"
          class="max-w-sm space-y-1.5"
        >
          <MeasureField
            :model-value="props.pd"
            label="Écart pupillaire total (mm)"
            :control-id="CONTROL_IDS.pdTotal"
            :error="error(CONTROL_IDS.pdTotal)"
            :disabled="props.disabled"
            @update:model-value="emit('update:pd', $event)"
          />
          <p class="text-sm text-muted">
            Écart pupillaire (PD) du ticket. Il est enregistré avec le centrage : inutile de
            repasser par cette étape.
          </p>
        </div>
        <p v-else-if="stage === 'AUTOREFRACTOR'" class="text-sm text-muted">
          L’écart pupillaire (PD) du ticket se saisit juste en dessous, dans la rubrique « Centrage
          ».
        </p>

        <ul
          v-if="notices(stage).length > 0"
          class="space-y-1.5 rounded-lg border border-warning bg-warning-soft px-3 py-2.5 text-sm text-ink"
        >
          <li
            v-for="notice in notices(stage)"
            :key="`${notice.eye}-${notice.text}`"
            class="flex items-start gap-2"
          >
            <AppIcon name="alert" :size="16" class="mt-0.5 text-warning" />
            <span class="min-w-0">
              {{ STAGE_LABELS[stage] }}, {{ EYE_SHORT_LABELS[notice.eye] }} · {{ notice.text }}
            </span>
          </li>
        </ul>
      </section>
    </template>

    <SectionCard flat>
      <div class="space-y-5">
        <TermChecklist
          group="AMETROPIA"
          legend="Type d’amétropie"
          hint="Choix du professionnel : aucun n’est déduit des chiffres. Plusieurs choix possibles."
          :columns="3"
          :id-base="CONTROL_IDS.ametropias"
          :rows="model.ametropias"
          :error="error(CONTROL_IDS.ametropias)"
          :other-error="error(CONTROL_IDS.ametropiaOther)"
          :disabled="props.disabled"
          @update:rows="model = { ...model, ametropias: $event }"
        />

        <TextAreaField
          :model-value="model.observations"
          label="Observations"
          :control-id="CONTROL_IDS.refractionObservations"
          :rows="2"
          :maxlength="TEXT_MAX_LENGTH"
          :error="error(CONTROL_IDS.refractionObservations)"
          :disabled="props.disabled"
          @update:model-value="model = { ...model, observations: $event }"
        />
      </div>
    </SectionCard>
  </div>
</template>
