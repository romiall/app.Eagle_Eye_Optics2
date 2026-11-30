<script setup lang="ts">
/**
 * Étape « Médicaments » (C04 ; DP §9 ; fichier 02, « Médicaments et orientation ») : plusieurs lignes de
 * médicaments en SAISIE LIBRE CONTRÔLÉE — aucune base de médicaments n'est utilisée. Seuls le nom et la
 * forme galénique (collyre, pommade, comprimé, autre) sont affichés pour une nouvelle ligne, avec le
 * bouton « Ajouter un médicament ». Les champs facultatifs d'un ancien dossier (dosage, posologie,
 * fréquence, durée, instructions) restent affichés s'ils portent déjà une valeur ou une erreur serveur,
 * afin de ne jamais masquer ni perdre de données existantes. Prescrire ne crée ni vente ni mouvement de stock.
 */
import { computed, nextTick } from 'vue'

import SelectField from '@/components/form/SelectField.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TextField from '@/components/form/TextField.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import { CONTROL_IDS } from '@/domain/clinical/controls'
import { TEXT_MAX_LENGTH } from '@/domain/clinical/fields'
import { DURATION_UNIT_LABELS, MEDICATION_FORM_LABELS } from '@/domain/clinical/labels'
import {
  blankOrder,
  DURATION_TEXT_MAX,
  DURATION_UNITS,
  type DurationUnit,
  FORM_OTHER_MAX,
  FREQUENCY_MAX,
  type MedicationForm,
  MEDICATION_FORMS,
  type MedicationsDraft,
  moveOrder,
  NAME_MAX,
  ORDERS_MAX,
  type OrderDraft,
  orderTitle,
  STRENGTH_MAX,
} from '@/domain/clinical/medications'
import { newUlid } from '@/domain/values/ulid'

const model = defineModel<MedicationsDraft>({ required: true })
const props = withDefaults(
  defineProps<{ errors: Readonly<Record<string, string>>; disabled?: boolean }>(),
  { disabled: false },
)

const formOptions = MEDICATION_FORMS.map((form) => ({
  value: form,
  label: MEDICATION_FORM_LABELS[form],
}))
const unitOptions = DURATION_UNITS.map((unit) => ({
  value: unit,
  label: DURATION_UNIT_LABELS[unit],
}))
const canAdd = computed(() => model.value.orders.length < ORDERS_MAX)

function error(index: number, field: string): string | null {
  return props.errors[CONTROL_IDS.order(index, field)] ?? null
}

function patch(index: number, changes: Partial<OrderDraft>): void {
  model.value = {
    orders: model.value.orders.map((order, position) =>
      position === index ? { ...order, ...changes } : order,
    ),
  }
}

async function add(): Promise<void> {
  model.value = { orders: [...model.value.orders, blankOrder(newUlid)] }
  await nextTick()
  document.getElementById(CONTROL_IDS.order(model.value.orders.length - 1, 'nom'))?.focus()
}

function remove(index: number): void {
  model.value = { orders: model.value.orders.filter((_order, position) => position !== index) }
}

async function move(index: number, direction: -1 | 1): Promise<void> {
  model.value = moveOrder(model.value, index, direction)
  await nextTick()
  // Le focus suit la ligne déplacée (le bouton de la même action sur sa nouvelle position).
  document
    .getElementById(`${CONTROL_IDS.order(index + direction, 'deplacer')}-${direction}`)
    ?.focus()
}

function chooseForm(index: number, value: string | null): void {
  const form = MEDICATION_FORMS.find((candidate) => candidate === value) ?? null
  patch(index, { form: form as MedicationForm | null })
}

function chooseUnit(index: number, value: string | null): void {
  const unit = DURATION_UNITS.find((candidate) => candidate === value) ?? null
  patch(index, { durationUnit: unit as DurationUnit | null })
}

function hasSavedStructuredDuration(order: OrderDraft, index: number): boolean {
  return (
    order.durationValue.trim() !== '' ||
    order.durationUnit !== null ||
    error(index, 'duree-nombre') !== null ||
    error(index, 'duree-unite') !== null
  )
}
</script>

<template>
  <div class="space-y-3">
    <p
      v-if="props.errors[CONTROL_IDS.orders]"
      :id="CONTROL_IDS.orders"
      tabindex="-1"
      class="text-sm font-medium text-danger"
    >
      <span aria-hidden="true">⚠ </span>{{ props.errors[CONTROL_IDS.orders] }}
    </p>
    <div
      v-if="model.orders.length === 0"
      class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-canvas px-4 py-3"
    >
      <p class="text-base text-muted">Aucun médicament prescrit à cette consultation.</p>
      <AppButton v-if="!props.disabled" variant="secondary" :disabled="!canAdd" @click="add"
        ><AppIcon name="plus" :size="18" />Ajouter un médicament</AppButton
      >
    </div>

    <ol v-else class="space-y-3">
      <li
        v-for="(order, index) in model.orders"
        :key="order.id"
        class="rounded-xl border border-line bg-canvas p-3.5 sm:p-4"
      >
        <fieldset class="m-0 min-w-0 space-y-3 border-0 p-0">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <legend class="p-0 text-base font-semibold break-words">
              Médicament {{ index + 1
              }}<template v-if="order.name.trim() !== ''"> : {{ order.name.trim() }}</template>
            </legend>
            <div v-if="!props.disabled" class="flex flex-wrap items-center gap-1.5">
              <template v-if="model.orders.length > 1">
                <AppButton
                  :id="`${CONTROL_IDS.order(index, 'deplacer')}--1`"
                  variant="ghost"
                  :disabled="index === 0"
                  :accessible-name="`Monter ${orderTitle(order, index)}`"
                  @click="move(index, -1)"
                  ><AppIcon name="chevron-up" :size="16" />Monter</AppButton
                >
                <AppButton
                  :id="`${CONTROL_IDS.order(index, 'deplacer')}-1`"
                  variant="ghost"
                  :disabled="index === model.orders.length - 1"
                  :accessible-name="`Descendre ${orderTitle(order, index)}`"
                  @click="move(index, 1)"
                  ><AppIcon name="chevron-down" :size="16" />Descendre</AppButton
                >
              </template>
              <AppButton
                variant="ghost"
                :accessible-name="`Retirer ${orderTitle(order, index)}`"
                @click="remove(index)"
                ><AppIcon name="trash" :size="16" />Retirer</AppButton
              >
            </div>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <TextField
              :model-value="order.name"
              label="Nom du médicament"
              :control-id="CONTROL_IDS.order(index, 'nom')"
              :maxlength="NAME_MAX"
              :error="error(index, 'nom')"
              :disabled="props.disabled"
              required
              @update:model-value="patch(index, { name: $event })"
            />
            <SelectField
              :model-value="order.form"
              label="Forme"
              placeholder="Choisir une forme…"
              :options="formOptions"
              :control-id="CONTROL_IDS.order(index, 'forme')"
              :error="error(index, 'forme')"
              :disabled="props.disabled"
              required
              @update:model-value="chooseForm(index, $event)"
            />
            <TextField
              v-if="order.form === 'OTHER'"
              :model-value="order.formOther"
              label="Autre forme : précisez"
              :control-id="CONTROL_IDS.order(index, 'forme-precision')"
              :maxlength="FORM_OTHER_MAX"
              :error="error(index, 'forme-precision')"
              :disabled="props.disabled"
              required
              class="col-span-full"
              @update:model-value="patch(index, { formOther: $event })"
            />

            <!-- Champs d'anciens dossiers : affichés uniquement s'ils contiennent déjà une donnée ou une erreur serveur. -->
            <TextField
              v-if="order.strength.trim() !== '' || error(index, 'dosage') !== null"
              :model-value="order.strength"
              label="Dosage ou concentration"
              :control-id="CONTROL_IDS.order(index, 'dosage')"
              :maxlength="STRENGTH_MAX"
              :error="error(index, 'dosage')"
              :disabled="props.disabled"
              class="col-span-full"
              @update:model-value="patch(index, { strength: $event })"
            />
            <TextAreaField
              v-if="order.dosage.trim() !== '' || error(index, 'posologie') !== null"
              :model-value="order.dosage"
              label="Posologie"
              :control-id="CONTROL_IDS.order(index, 'posologie')"
              :rows="1"
              :maxlength="TEXT_MAX_LENGTH"
              :error="error(index, 'posologie')"
              :disabled="props.disabled"
              class="col-span-full"
              @update:model-value="patch(index, { dosage: $event })"
            />
            <TextField
              v-if="order.frequency.trim() !== '' || error(index, 'frequence') !== null"
              :model-value="order.frequency"
              label="Fréquence"
              :control-id="CONTROL_IDS.order(index, 'frequence')"
              :maxlength="FREQUENCY_MAX"
              :error="error(index, 'frequence')"
              :disabled="props.disabled"
              @update:model-value="patch(index, { frequency: $event })"
            />
            <TextField
              v-if="order.durationText.trim() !== '' || error(index, 'duree') !== null"
              :model-value="order.durationText"
              label="Durée (texte)"
              :control-id="CONTROL_IDS.order(index, 'duree')"
              :maxlength="DURATION_TEXT_MAX"
              :error="error(index, 'duree')"
              :disabled="props.disabled"
              @update:model-value="patch(index, { durationText: $event })"
            />
            <template v-if="hasSavedStructuredDuration(order, index)">
              <TextField
                :model-value="order.durationValue"
                label="Durée structurée : nombre"
                inputmode="numeric"
                :control-id="CONTROL_IDS.order(index, 'duree-nombre')"
                :maxlength="10"
                :error="error(index, 'duree-nombre')"
                :disabled="props.disabled"
                @update:model-value="patch(index, { durationValue: $event })"
              />
              <SelectField
                :model-value="order.durationUnit"
                label="Durée structurée : unité"
                placeholder="Choisir l’unité…"
                :options="unitOptions"
                :control-id="CONTROL_IDS.order(index, 'duree-unite')"
                :error="error(index, 'duree-unite')"
                :disabled="props.disabled"
                @update:model-value="chooseUnit(index, $event)"
              />
            </template>
            <TextAreaField
              v-if="order.instructions.trim() !== '' || error(index, 'instructions') !== null"
              :model-value="order.instructions"
              label="Instructions"
              :control-id="CONTROL_IDS.order(index, 'instructions')"
              :rows="2"
              :maxlength="TEXT_MAX_LENGTH"
              :error="error(index, 'instructions')"
              :disabled="props.disabled"
              class="col-span-full"
              @update:model-value="patch(index, { instructions: $event })"
            />
          </div>
        </fieldset>
      </li>
    </ol>

    <div
      v-if="model.orders.length > 0 && (!props.disabled || !canAdd)"
      class="flex flex-wrap items-center gap-x-4 gap-y-2"
    >
      <AppButton v-if="!props.disabled" variant="secondary" :disabled="!canAdd" @click="add"
        ><AppIcon name="plus" :size="18" />Ajouter un médicament</AppButton
      >
      <p v-if="!canAdd" class="text-sm text-muted">Vingt médicaments au plus par consultation.</p>
    </div>
  </div>
</template>
