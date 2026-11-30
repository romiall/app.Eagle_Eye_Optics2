<script setup lang="ts">
/**
 * Étape « Antécédents » (DP §5 ; fichier 02) : trois groupes (oculaires, médicaux, familiaux
 * oculaires) en sélection multiple, « Autre » à préciser, un commentaire par groupe et « Aucun
 * connu » exclusif des autres valeurs du groupe. Un groupe jamais ouvert reste « non renseigné » : il
 * n'est pas envoyé, et surtout pas comme « Aucun connu ». L'état de chaque groupe est écrit en toutes
 * lettres (non renseigné, aucun connu, renseigné) : ce n'est jamais la couleur seule.
 */
import { computed, ref } from 'vue'

import TextAreaField from '@/components/form/TextAreaField.vue'
import SectionCard from '@/components/layout/SectionCard.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import { CONTROL_IDS } from '@/domain/clinical/controls'
import { HISTORY_GROUP_LABELS, HISTORY_GROUPS, type HistoryGroup } from '@/domain/clinical/labels'
import {
  type HistoriesDraft,
  type HistoryGroupDraft,
  isHistoryGroupFilled,
  TEXT_MAX_LENGTH,
  type TermRow,
} from '@/domain/clinical/steps'

import TermChecklist from './TermChecklist.vue'

const model = defineModel<HistoriesDraft>({ required: true })
const props = withDefaults(
  defineProps<{ errors: Readonly<Record<string, string>>; disabled?: boolean }>(),
  { disabled: false },
)

const quickNotice = ref<string | null>(null)

function update(group: HistoryGroup, patch: Partial<HistoryGroupDraft>): void {
  quickNotice.value = null
  model.value = { ...model.value, [group]: { ...model.value[group], ...patch } }
}

const emptyGroups = computed(() =>
  HISTORY_GROUPS.filter((group) => !isHistoryGroupFilled(model.value[group])),
)
const allKnownNone = computed(() =>
  HISTORY_GROUPS.every(
    (group) => model.value[group].knownNone && model.value[group].terms.length === 0,
  ),
)

/**
 * Geste explicite (uniquement sur clic) : coche « Aucun connu » sur les groupes encore vides,
 * sans jamais écraser un groupe qui porte déjà une case cochée.
 */
function markEmptyKnownNone(): void {
  const targets = emptyGroups.value
  if (targets.length === 0) return
  const next: HistoriesDraft = { ...model.value }
  for (const group of targets) {
    next[group] = { ...next[group], knownNone: true }
  }
  model.value = next
  quickNotice.value =
    targets.length === HISTORY_GROUPS.length
      ? 'Les 3 groupes d’antécédents sont marqués « Aucun connu ».'
      : `${targets.length} groupe${targets.length > 1 ? 's' : ''} vide${targets.length > 1 ? 's' : ''} marqué${targets.length > 1 ? 's' : ''} « Aucun connu » (les groupes déjà saisis sont conservés).`
}

function clearAllKnownNone(): void {
  const next: HistoriesDraft = { ...model.value }
  for (const group of HISTORY_GROUPS) {
    if (next[group].knownNone) next[group] = { ...next[group], knownNone: false }
  }
  model.value = next
  quickNotice.value = '« Aucun connu » retiré des groupes d’antécédents.'
}

function error(controlId: string): string | null {
  return props.errors[controlId] ?? null
}

function hasSavedComments(group: HistoryGroup): boolean {
  return (
    model.value[group].comments.trim() !== '' || error(CONTROL_IDS.historyComments(group)) !== null
  )
}

interface GroupStatus {
  tone: ChipTone
  icon: string | undefined
  text: string
}

/** État du groupe, écrit en toutes lettres : la teinte et l'icône de la puce l'accompagnent. */
function status(group: HistoryGroup): GroupStatus {
  const value = model.value[group]
  if (!isHistoryGroupFilled(value)) {
    return { tone: 'neutral', icon: undefined, text: 'Non renseigné' }
  }
  if (value.knownNone) return { tone: 'info', icon: 'check', text: 'Aucun connu' }
  return { tone: 'success', icon: 'check-circle', text: 'Renseigné' }
}

function setTerms(group: HistoryGroup, rows: TermRow[]): void {
  update(group, { terms: rows })
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="text-sm text-muted">
        Un groupe laissé vide reste « non renseigné » (distinct de « Aucun connu »).
      </p>
      <div v-if="!props.disabled" class="flex flex-wrap items-center gap-2">
        <AppButton v-if="emptyGroups.length > 0" variant="primary" @click="markEmptyKnownNone">
          <AppIcon name="check" :size="18" />Tout marquer : Aucun connu (RAS)
        </AppButton>
        <AppButton v-else-if="allKnownNone" variant="ghost" @click="clearAllKnownNone">
          Réinitialiser « Aucun connu »
        </AppButton>
      </div>
    </div>
    <p v-if="quickNotice" role="status" aria-live="polite" class="text-sm font-medium text-primary">
      <span aria-hidden="true">✓ </span>{{ quickNotice }}
    </p>
    <div class="grid gap-3 lg:grid-cols-3">
      <SectionCard v-for="group in HISTORY_GROUPS" :key="group" as="section" flat>
        <!-- Cases et état du groupe partagent ce conteneur ; les champs de commentaires ne sont plus affichés. -->
        <div class="space-y-3">
          <TermChecklist
            :group="group"
            :legend="HISTORY_GROUP_LABELS[group]"
            :columns="1"
            :id-base="CONTROL_IDS.historyGroup(group)"
            :rows="model[group].terms"
            :known-none="model[group].knownNone"
            :error="error(CONTROL_IDS.historyGroup(group)) ?? error(CONTROL_IDS.historyNone(group))"
            :other-error="error(CONTROL_IDS.historyOther(group))"
            :disabled="props.disabled"
            @update:rows="setTerms(group, $event)"
            @update:known-none="update(group, { knownNone: $event })"
          />
          <TextAreaField
            v-if="hasSavedComments(group)"
            :model-value="model[group].comments"
            :label="`Commentaires sur les ${HISTORY_GROUP_LABELS[group].toLowerCase()}`"
            :control-id="CONTROL_IDS.historyComments(group)"
            :rows="1"
            :maxlength="TEXT_MAX_LENGTH"
            :error="error(CONTROL_IDS.historyComments(group))"
            :disabled="props.disabled"
            @update:model-value="update(group, { comments: $event })"
          />
          <StatusChip :tone="status(group).tone" :icon="status(group).icon" as="p"
            ><span class="sr-only">{{ HISTORY_GROUP_LABELS[group] }}, </span>État :
            {{ status(group).text }}</StatusChip
          >
        </div>
      </SectionCard>
    </div>
  </div>
</template>
