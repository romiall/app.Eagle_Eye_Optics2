<script setup lang="ts">
/**
 * Étape « Motif et lunettes » (DP §4 ; fichier 02) : motifs en sélection multiple (« Autre » à
 * préciser), « Porte actuellement des lunettes » oui / non / non renseigné et, si oui seulement,
 * la durée en texte et « ancienne correction disponible » oui / non / non renseigné. Si la réponse
 * n'est pas « Oui », ces deux champs sont masqués et jamais envoyés (le serveur refuse le contraire) :
 * l'écran le dit si des réponses restent en mémoire.
 * Le champ libre « Plaintes et symptômes » n'est plus affiché par défaut ; il reste visible si un
 * dossier déjà enregistré porte une valeur (ou une erreur serveur) pour ne jamais perdre de données.
 */
import { computed } from 'vue'

import QuickChoices from '@/components/clinical/QuickChoices.vue'
import TextAreaField from '@/components/form/TextAreaField.vue'
import TextField from '@/components/form/TextField.vue'
import YesNoField from '@/components/form/YesNoField.vue'
import SectionCard from '@/components/layout/SectionCard.vue'
import { CONTROL_IDS } from '@/domain/clinical/controls'
import {
  type AnamnesisDraft,
  glassesAnswersIgnored,
  TEXT_MAX_LENGTH,
} from '@/domain/clinical/steps'

import TermChecklist from './TermChecklist.vue'

const model = defineModel<AnamnesisDraft>({ required: true })
const props = withDefaults(
  defineProps<{ errors: Readonly<Record<string, string>>; disabled?: boolean }>(),
  { disabled: false },
)

function update<K extends keyof AnamnesisDraft>(key: K, value: AnamnesisDraft[K]): void {
  model.value = { ...model.value, [key]: value }
}

const ignored = computed(() => glassesAnswersIgnored(model.value))

/** Durées de port fréquentes : un clic remplit la durée sans devoir la taper. */
const GLASSES_DURATIONS = [
  '< 6 mois',
  '1 an',
  '2 ans',
  '3 ans',
  '5 ans',
  'Depuis l’enfance',
] as const

function error(controlId: string): string | null {
  return props.errors[controlId] ?? null
}

const showSavedSymptoms = computed(
  () => model.value.symptoms.trim() !== '' || error(CONTROL_IDS.symptoms) !== null,
)
</script>

<template>
  <div class="space-y-4">
    <TermChecklist
      group="COMPLAINT"
      legend="Motifs de la consultation"
      :columns="3"
      :id-base="CONTROL_IDS.complaints"
      :rows="model.complaints"
      :error="error(CONTROL_IDS.complaints)"
      :other-error="error(CONTROL_IDS.complaintOther)"
      :disabled="props.disabled"
      @update:rows="update('complaints', $event)"
    />

    <TextAreaField
      v-if="showSavedSymptoms"
      :model-value="model.symptoms"
      label="Plaintes et symptômes"
      :control-id="CONTROL_IDS.symptoms"
      :rows="2"
      :maxlength="TEXT_MAX_LENGTH"
      :error="error(CONTROL_IDS.symptoms)"
      :disabled="props.disabled"
      @update:model-value="update('symptoms', $event)"
    />

    <SectionCard flat>
      <div class="space-y-4">
        <YesNoField
          :model-value="model.wearsGlasses"
          legend="Porte actuellement des lunettes"
          :control-id="CONTROL_IDS.wearsGlasses"
          :error="error(CONTROL_IDS.wearsGlasses)"
          :disabled="props.disabled"
          @update:model-value="update('wearsGlasses', $event)"
        />
        <template v-if="model.wearsGlasses === true">
          <div class="space-y-2">
            <TextField
              :model-value="model.glassesDuration"
              label="Depuis combien de temps"
              hint="En texte libre."
              :control-id="CONTROL_IDS.glassesDuration"
              :maxlength="TEXT_MAX_LENGTH"
              :error="error(CONTROL_IDS.glassesDuration)"
              :disabled="props.disabled"
              class="max-w-md"
              @update:model-value="update('glassesDuration', $event)"
            />
            <QuickChoices
              legend="Durées courantes : touchez pour remplir"
              :values="GLASSES_DURATIONS"
              :disabled="props.disabled"
              @pick="update('glassesDuration', $event)"
            />
          </div>
          <YesNoField
            :model-value="model.previousCorrectionAvailable"
            legend="Ancienne correction disponible"
            :control-id="CONTROL_IDS.previousCorrection"
            :error="error(CONTROL_IDS.previousCorrection)"
            :disabled="props.disabled"
            @update:model-value="update('previousCorrectionAvailable', $event)"
          />
        </template>
        <p v-if="ignored" class="text-sm font-medium text-warning">
          <span aria-hidden="true">⚠ </span>La durée et l’ancienne correction saisies ne sont pas
          enregistrées tant que « Porte actuellement des lunettes » n’est pas « Oui ».
        </p>
      </div>
    </SectionCard>
  </div>
</template>
