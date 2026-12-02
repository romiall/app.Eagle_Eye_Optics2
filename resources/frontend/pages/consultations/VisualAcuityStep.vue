<script setup lang="ts">
/**
 * Étape « Acuité visuelle » (C02 ; DP §6 et §7 ; fichier 02) : acuité de loin et de près, sans et avec
 * correction, pour OD, OG et OU (douze valeurs), puis acuité après correction OD, OG, OU (trois valeurs, sans
 * distinction loin/près). Toutes les valeurs sont facultatives : une case vide est « non mesuré », jamais zéro ;
 * « 0 » est une valeur.
 *
 * L'échelle est choisie explicitement pour chaque groupe (loin, près, après correction) ; la valeur lue est
 * conservée telle que saisie (« 10/10 », « 6/6 », « P2 »). AUCUNE conversion entre échelles n'est faite : des
 * échelles différentes dans un même groupe sont signalées, leurs valeurs ne sont pas comparables. Les valeurs
 * usuelles proposées (famille de l'échelle : dixièmes, Snellen, Parinaud) n'ont aucune valeur clinique : la saisie
 * libre reste toujours possible.
 *
 * Choix direct, sans menu déroulant : une rangée de boutons radio, un par échelle active du cabinet, un seul geste.
 * Quand le cabinet n'a qu'UNE échelle active, elle s'applique d'office et son choix n'est pas proposé (rien n'est
 * deviné : il n'y en a pas d'autre).
 *
 * Saisie rapide, comme le carnet (sans correction puis avec correction, OD puis OG) : sous chaque tableau, les
 * valeurs usuelles de l'échelle du groupe sont des boutons qui remplissent la dernière case touchée, ou la
 * première case vide, puis passent à la suivante. Une valeur nouvelle prend l'échelle déjà choisie pour le
 * groupe. Le formulaire est tenu par l'écran ; ce composant affiche les erreurs reçues par identifiant de
 * contrôle.
 */
import { computed, ref, watch } from 'vue'

import MeasureField from '@/components/clinical/MeasureField.vue'
import OpticalTable, {
  type OpticalColumn,
  type OpticalMeasures,
} from '@/components/clinical/OpticalTable.vue'
import QuickChoices from '@/components/clinical/QuickChoices.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import {
  ACUITY_GROUPS,
  ACUITY_SLOTS,
  type AcuityCorrection,
  type AcuityEye,
  type AcuityGroup,
  acuitySlotKey,
  CORRECTION_TITLES,
  groupScale,
  mixedScaleGroups,
  setAcuityValue,
  setGroupScale,
  type VisualAcuityDraft,
} from '@/domain/clinical/acuity'
import { acuityQuickValues, acuitySuggestions, isDemoScale } from '@/domain/clinical/acuityScales'
import { CONTROL_IDS } from '@/domain/clinical/controls'
import type { VisualAcuityScale } from '@/domain/contracts/generated'

const model = defineModel<VisualAcuityDraft>({ required: true })
const props = withDefaults(
  defineProps<{
    errors: Readonly<Record<string, string>>
    disabled?: boolean
    scales: readonly VisualAcuityScale[]
    /** Les échelles ont été lues sur le serveur (sinon la saisie des échelles est impossible). */
    scalesReady?: boolean
  }>(),
  { disabled: false, scalesReady: true },
)

const EYES: readonly AcuityEye[] = ['OD', 'OG', 'OU']
/** Les boutons de valeurs usuelles remplissent OD puis OG, comme le carnet ; « OU » se saisit à la main. */
const QUICK_EYES: readonly AcuityEye[] = ['OD', 'OG']

const activeScales = computed(() => props.scales.filter((scale) => scale.active))
const mixed = computed(() => new Set(mixedScaleGroups(model.value).map((group) => group.key)))
const hasDemo = computed(() => props.scales.some((scale) => isDemoScale(scale.code)))
/** Case visée par les boutons de valeurs usuelles, par groupe (dernière case touchée, puis la suivante). */
const targets = ref<Record<string, string>>({})

/** Échelle de près (Parinaud) : utilisée pour « Acuité de près » uniquement, retirée de loin et après correction. */
function isNearScale(scale: VisualAcuityScale): boolean {
  return /parinaud|\bp2\b|near|pr[eè]s/i.test(`${scale.code} ${scale.label}`)
}

function activeScalesFor(group: AcuityGroup): VisualAcuityScale[] {
  if (group.distance === 'NEAR') {
    const near = activeScales.value.filter((scale) => isNearScale(scale))
    return near.length > 0 ? near : activeScales.value
  }
  const distance = activeScales.value.filter((scale) => !isNearScale(scale))
  return distance.length > 0 ? distance : activeScales.value
}

/** L'unique échelle active proposée pour ce groupe, s'il n'y en a qu'une : aucun choix radio à faire. */
function soleScaleFor(group: AcuityGroup): VisualAcuityScale | null {
  const candidates = activeScalesFor(group)
  return candidates.length === 1 ? (candidates[0] ?? null) : null
}

/** Échelle du groupe : celle des valeurs saisies, sinon l'unique échelle active du groupe, sinon aucune. */
function usedScale(group: AcuityGroup): string | null {
  if (mixed.value.has(group.key)) return null
  return groupScale(model.value, group.key) ?? soleScaleFor(group)?.id ?? null
}

/** Vrai quand le groupe n'a qu'une échelle applicable et l'utilise (ou n'en utilise aucune) : pas de choix radio à montrer. */
function scaleIsImposed(group: AcuityGroup): boolean {
  const sole = soleScaleFor(group)
  if (sole === null || mixed.value.has(group.key)) return false
  const used = groupScale(model.value, group.key)
  return used === null || used === sole.id
}

function scaleOptions(group: AcuityGroup): { value: string; label: string }[] {
  const allowed = activeScalesFor(group)
  const options = allowed.map((scale) => ({ value: scale.id, label: scale.label }))
  // Une échelle déjà enregistrée sur ce groupe (désactivée ou Parinaud archivée) reste visible : jamais retirée en silence.
  const used = groupScale(model.value, group.key)
  if (used !== null && !allowed.some((scale) => scale.id === used)) {
    const extra = props.scales.find((scale) => scale.id === used)
    if (extra !== undefined) {
      return [
        ...options,
        { value: extra.id, label: extra.active ? extra.label : `${extra.label} (désactivée)` },
      ]
    }
  }
  return options
}

/**
 * Yeux affichés par groupe :
 * - « Acuité de loin » : OD et OG uniquement (sans « Les deux yeux ») ;
 * - « Acuité de près » et « Acuité après correction » : « Les deux yeux (OU) » uniquement (sans OD ni OG).
 * Si un dossier déjà enregistré porte des valeurs (ou une erreur) sur un œil masqué, toutes les lignes
 * restent affichées afin de ne jamais perdre ni masquer une donnée existante.
 */
function hasEyeContent(group: AcuityGroup, eyes: readonly AcuityEye[]): boolean {
  return eyes.some((eye) =>
    group.corrections.some(
      (correction) =>
        valueOf(group, correction, eye).trim() !== '' ||
        props.errors[CONTROL_IDS.acuityValue(slotKey(group, correction, eye))] !== undefined,
    ),
  )
}

function eyesFor(group: AcuityGroup): readonly AcuityEye[] {
  if (group.distance === 'FAR') {
    return hasEyeContent(group, ['OU']) ? EYES : (['OD', 'OG'] as const)
  }
  return hasEyeContent(group, ['OD', 'OG']) ? EYES : (['OU'] as const)
}

function columns(group: AcuityGroup): OpticalColumn[] {
  return group.corrections.map((correction) => ({
    key: correction,
    label: CORRECTION_TITLES[correction],
  }))
}

function slotKey(group: AcuityGroup, correction: string, eye: AcuityEye): string {
  return acuitySlotKey(group.context, group.distance, correction as AcuityCorrection, eye)
}

function measures(group: AcuityGroup): OpticalMeasures {
  const result: Record<string, Record<string, string>> = {}
  for (const eye of EYES) {
    const row: Record<string, string> = {}
    for (const correction of group.corrections) {
      row[correction] = model.value[slotKey(group, correction, eye)]?.value ?? ''
    }
    result[eye] = row
  }
  return result
}

function errorsOf(group: AcuityGroup): Record<string, string> {
  const result: Record<string, string> = {}
  for (const eye of EYES) {
    for (const correction of group.corrections) {
      const message = props.errors[CONTROL_IDS.acuityValue(slotKey(group, correction, eye))]
      if (message !== undefined) result[`${eye}.${correction}`] = message
    }
  }
  return result
}

/** L'échelle (code et libellé) du groupe : de sa famille dépendent les valeurs usuelles proposées. */
function usedScaleOf(group: AcuityGroup): VisualAcuityScale | null {
  const id = usedScale(group)
  return props.scales.find((scale) => scale.id === id) ?? null
}

function suggestionsOf(group: AcuityGroup): readonly string[] {
  const scale = usedScaleOf(group)
  return acuitySuggestions(scale?.code ?? null, scale?.label ?? '')
}

function listId(group: AcuityGroup): string {
  return `acuite-valeurs-${group.key.replaceAll('|', '-')}`
}

function chooseScale(group: AcuityGroup, scaleId: string | null): void {
  model.value = setGroupScale(model.value, group.key, scaleId)
}

/** Une valeur nouvelle prend l'échelle déjà choisie pour le groupe (ou l'unique échelle active). */
function withGroupScale(
  group: AcuityGroup,
  draft: VisualAcuityDraft,
  key: string,
): VisualAcuityDraft {
  const cell = draft[key]
  if (cell === undefined || cell.scaleId !== null) return draft
  const inherited = usedScale(group)
  return inherited === null ? draft : { ...draft, [key]: { ...cell, scaleId: inherited } }
}

function setValue(group: AcuityGroup, correction: string, eye: AcuityEye, value: string): void {
  const key = slotKey(group, correction, eye)
  model.value = withGroupScale(group, setAcuityValue(model.value, key, value), key)
}

// --- Valeurs usuelles en boutons -------------------------------------------------------------------

function quickValues(group: AcuityGroup): readonly string[] {
  const scale = usedScaleOf(group)
  return acuityQuickValues(scale?.code ?? null, scale?.label ?? '')
}

/** Cases remplies par les boutons : OD puis OG sur les tableaux complets, OU sur l'acuité après correction. */
function quickSlots(group: AcuityGroup): string[] {
  const eyes = eyesFor(group)
  const targetEyes = eyes.includes('OD') ? QUICK_EYES : eyes
  return group.corrections.flatMap((correction) =>
    targetEyes.map((eye) => slotKey(group, correction, eye)),
  )
}

function isEmptyAt(draft: VisualAcuityDraft, key: string): boolean {
  return (draft[key]?.value ?? '').trim() === ''
}

/** Case visée : la dernière case touchée du groupe, sinon la première case vide. */
function targetOf(group: AcuityGroup): string | null {
  const order = quickSlots(group)
  const wanted = targets.value[group.key]
  if (wanted !== undefined && order.includes(wanted)) return wanted
  return order.find((key) => isEmptyAt(model.value, key)) ?? order[0] ?? null
}

/** Dit où ira la prochaine valeur (« sans correction, OD »). */
function targetLabel(group: AcuityGroup): string {
  const key = targetOf(group)
  const slot = key === null ? undefined : ACUITY_SLOTS.find((entry) => entry.key === key)
  return slot === undefined
    ? 'la case suivante'
    : `${CORRECTION_TITLES[slot.correction].toLowerCase()}, ${slot.eye}`
}

/** Toucher une case la désigne comme cible des boutons, comme au carnet on pose le doigt sur la ligne. */
function trackFocus(group: AcuityGroup, event: FocusEvent): void {
  const element = event.target
  if (!(element instanceof HTMLElement)) return
  const key = quickSlots(group).find(
    (candidate) => CONTROL_IDS.acuityValue(candidate) === element.id,
  )
  if (key !== undefined) targets.value = { ...targets.value, [group.key]: key }
}

function pickValue(group: AcuityGroup, value: string): void {
  const key = targetOf(group)
  if (key === null) return
  const next = withGroupScale(group, setAcuityValue(model.value, key, value), key)
  model.value = next
  const order = quickSlots(group)
  const following = order
    .slice(order.indexOf(key) + 1)
    .find((candidate) => isEmptyAt(next, candidate))
  targets.value = { ...targets.value, [group.key]: following ?? key }
}

function valueOf(group: AcuityGroup, correction: string, eye: AcuityEye): string {
  return model.value[slotKey(group, correction, eye)]?.value ?? ''
}

const copiedNotice = ref<{ groupKey: string; message: string } | null>(null)

function isCollapsible(group: AcuityGroup): boolean {
  return group.key === 'PRELIMINARY|NEAR'
}

function eligibleGroupsForScale(scaleId: string): AcuityGroup[] {
  return ACUITY_GROUPS.filter((target) =>
    activeScalesFor(target).some((scale) => scale.id === scaleId),
  )
}

function allGroupsUseScale(scaleId: string): boolean {
  return eligibleGroupsForScale(scaleId).every((group) => usedScale(group) === scaleId)
}

/** Applique en un clic l'échelle choisie aux tableaux compatibles (geste explicite, aucune conversion). */
function applyScaleToAll(group: AcuityGroup): void {
  const scaleId = usedScale(group)
  if (scaleId === null) return
  const targetsToUpdate = eligibleGroupsForScale(scaleId)
  let next = model.value
  for (const target of targetsToUpdate) {
    next = setGroupScale(next, target.key, scaleId)
  }
  model.value = next
  const label = usedScaleOf(group)?.label ?? ''
  copiedNotice.value = {
    groupKey: group.key,
    message:
      label === ''
        ? 'Échelle appliquée aux autres tableaux.'
        : `Échelle « ${label} » appliquée aux autres tableaux.`,
  }
}

function hasGroupValues(group: AcuityGroup): boolean {
  return EYES.some((eye) =>
    group.corrections.some((correction) => valueOf(group, correction, eye).trim() !== ''),
  )
}

function hasGroupErrors(group: AcuityGroup): boolean {
  return (
    Object.keys(errorsOf(group)).length > 0 ||
    props.errors[CONTROL_IDS.acuityScale(group.key)] !== undefined
  )
}

/** Seule l'acuité de près reste repliée tant qu'elle est vide (toujours présente dans le DOM). */
const groupOpen = ref<Record<string, boolean>>({
  'PRELIMINARY|FAR': true,
  'PRELIMINARY|NEAR': false,
  'POST_REFRACTION|UNSPECIFIED': true,
})

watch(
  () =>
    ACUITY_GROUPS.map((group) => ({
      key: group.key,
      needed: !isCollapsible(group) || hasGroupValues(group) || hasGroupErrors(group),
    })),
  (states) => {
    for (const entry of states) {
      if (entry.needed && !groupOpen.value[entry.key]) {
        groupOpen.value = { ...groupOpen.value, [entry.key]: true }
      }
    }
  },
  { immediate: true },
)

/** Remplit 10/10 OD et OG (sans correction) en un clic explicite sur l'échelle en dixièmes. */
function isTenthsScale(group: AcuityGroup): boolean {
  const scale = usedScaleOf(group)
  if (scale === null) return false
  return /10|tenth|dix/i.test(`${scale.code} ${scale.label}`)
}

function fillTenOutOfTen(group: AcuityGroup): void {
  const correction = group.corrections[0]
  const scaleId = usedScale(group)
  if (correction === undefined || scaleId === null) return
  let next = model.value
  for (const eye of ['OD', 'OG'] as const) {
    const key = slotKey(group, correction, eye)
    next = setAcuityValue(next, key, '10/10')
    const cell = next[key]
    if (cell !== undefined) next = { ...next, [key]: { ...cell, scaleId } }
  }
  model.value = next
  copiedNotice.value = {
    groupKey: group.key,
    message: `10/10 renseigné pour OD et OG (${group.title}).`,
  }
}

function hasOdValues(group: AcuityGroup): boolean {
  return group.corrections.some((correction) => valueOf(group, correction, 'OD').trim() !== '')
}

/** Copie explicite (uniquement sur clic) des valeurs OD vers OG dans le tableau courant. */
function copyOdToOg(group: AcuityGroup): void {
  let next = model.value
  for (const correction of group.corrections) {
    const odKey = slotKey(group, correction, 'OD')
    const ogKey = slotKey(group, correction, 'OG')
    const odCell = next[odKey]
    if (odCell === undefined) continue
    next = setAcuityValue(next, ogKey, odCell.value)
    if (odCell.value.trim() !== '') {
      const targetScale = odCell.scaleId ?? usedScale(group)
      const ogCell = next[ogKey]
      if (ogCell !== undefined && targetScale !== null) {
        next = { ...next, [ogKey]: { ...ogCell, scaleId: targetScale } }
      }
    }
  }
  model.value = next
  copiedNotice.value = {
    groupKey: group.key,
    message: `Valeurs OD copiées vers OG (${group.title}) : vérifiez OG avant d’enregistrer.`,
  }
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-muted">
      Saisissez les valeurs lues dans l’échelle choisie (case vide = non mesuré ; « 0 » est une
      valeur ; aucune conversion).
    </p>
    <p
      v-if="props.scalesReady && props.scales.length === 0"
      role="alert"
      class="rounded-xl border border-warning bg-warning-soft p-3 text-base font-medium text-ink"
    >
      <span aria-hidden="true">⚠ </span>Aucune échelle d’acuité n’est configurée pour ce cabinet :
      les acuités ne peuvent pas être saisies. Demandez à l’exploitant de les créer (commande
      <code>eeo:clinical:scales</code>).
    </p>
    <p
      v-else-if="!props.scalesReady"
      role="alert"
      class="rounded-xl border border-warning bg-warning-soft p-3 text-base font-medium text-ink"
    >
      <span aria-hidden="true">⚠ </span>Les échelles d’acuité n’ont pas pu être lues : le choix de
      l’échelle est indisponible. Aucune échelle n’est devinée.
    </p>
    <p v-if="hasDemo" class="text-xs font-medium text-muted">
      Échelles de démonstration : non validées cliniquement, à remplacer par celles du cabinet.
    </p>

    <section
      v-for="group in ACUITY_GROUPS"
      :key="group.key"
      :class="isCollapsible(group) ? 'rounded-xl border border-line bg-canvas p-3' : 'space-y-2.5'"
      @focusin="trackFocus(group, $event)"
    >
      <button
        v-if="isCollapsible(group)"
        type="button"
        :aria-expanded="groupOpen[group.key] === true"
        class="flex min-h-11 w-full items-center justify-between gap-3 text-left text-base font-semibold text-ink hover:text-primary"
        @click="groupOpen = { ...groupOpen, [group.key]: !groupOpen[group.key] }"
      >
        <span class="flex flex-wrap items-center gap-2">
          <span>{{ group.title }}</span>
          <span
            v-if="hasGroupValues(group)"
            class="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent"
            >Renseignée</span
          >
          <span v-else class="text-sm font-normal text-muted">(ouvrir pour saisir)</span>
        </span>
        <AppIcon
          name="chevron-down"
          :size="18"
          :class="['shrink-0 transition-transform', groupOpen[group.key] ? 'rotate-180' : '']"
        />
      </button>

      <div
        v-show="!isCollapsible(group) || groupOpen[group.key] === true"
        :class="isCollapsible(group) ? 'mt-3 space-y-2.5' : 'space-y-2.5'"
      >
        <datalist :id="listId(group)">
          <option
            v-for="suggestion in suggestionsOf(group)"
            :key="suggestion"
            :value="suggestion"
          />
        </datalist>
        <OpticalTable
          :caption="group.title"
          :columns="columns(group)"
          :eyes="eyesFor(group)"
          :model-value="measures(group)"
          :errors="errorsOf(group)"
        >
          <template #intro>
            <div class="flex flex-wrap items-end justify-between gap-2">
              <div class="min-w-0 flex-1">
                <p v-if="scaleIsImposed(group)" class="text-sm text-muted">
                  Échelle utilisée :
                  <strong class="font-semibold text-ink">{{ soleScaleFor(group)?.label }}</strong>
                </p>
                <!-- Choix direct de l'échelle : un bouton radio par échelle active, jamais un menu déroulant. -->
                <fieldset
                  v-else-if="scaleOptions(group).length > 0"
                  :id="CONTROL_IDS.acuityScale(group.key)"
                  tabindex="-1"
                  class="min-w-0"
                >
                  <legend class="mb-1.5 p-0 text-sm leading-5 font-semibold text-ink">
                    {{ group.title }} : échelle utilisée
                  </legend>
                  <div class="flex flex-wrap gap-2">
                    <label
                      v-for="option in scaleOptions(group)"
                      :key="option.value"
                      :for="`${CONTROL_IDS.acuityScale(group.key)}-${option.value}`"
                      class="flex min-h-11 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-1 text-sm text-ink hover:border-primary has-checked:border-gold has-checked:bg-primary-soft has-checked:font-medium has-disabled:cursor-not-allowed has-disabled:bg-disabled sm:text-base"
                    >
                      <input
                        :id="`${CONTROL_IDS.acuityScale(group.key)}-${option.value}`"
                        type="radio"
                        :name="CONTROL_IDS.acuityScale(group.key)"
                        class="size-5 shrink-0 accent-primary"
                        :checked="groupScale(model, group.key) === option.value"
                        :disabled="props.disabled || !props.scalesReady"
                        @change="chooseScale(group, option.value)"
                      />
                      <span>{{ option.label }}</span>
                    </label>
                  </div>
                  <p
                    v-if="props.errors[CONTROL_IDS.acuityScale(group.key)]"
                    class="mt-1.5 flex items-start gap-1.5 text-sm leading-5 font-medium text-danger"
                  >
                    <span aria-hidden="true" class="shrink-0">⚠ </span
                    ><span>{{ props.errors[CONTROL_IDS.acuityScale(group.key)] }}</span>
                  </p>
                </fieldset>
              </div>
              <div v-if="!props.disabled" class="flex flex-wrap items-center gap-2">
                <AppButton
                  v-if="isTenthsScale(group) && eyesFor(group).includes('OD')"
                  variant="secondary"
                  :accessible-name="`Remplir 10/10 pour OD et OG (${group.title})`"
                  @click="fillTenOutOfTen(group)"
                >
                  10/10 OD &amp; OG
                </AppButton>
                <AppButton
                  v-if="
                    activeScalesFor(group).length > 1 &&
                    groupScale(model, group.key) !== null &&
                    eligibleGroupsForScale(usedScale(group)!).length > 1 &&
                    !allGroupsUseScale(usedScale(group)!)
                  "
                  variant="ghost"
                  :accessible-name="`Appliquer l’échelle choisie pour ${group.title} aux autres tableaux`"
                  @click="applyScaleToAll(group)"
                >
                  Appliquer aux autres tableaux
                </AppButton>
                <AppButton
                  v-if="hasOdValues(group) && eyesFor(group).includes('OD')"
                  variant="ghost"
                  :accessible-name="`Copier les valeurs OD vers OG pour ${group.title}`"
                  @click="copyOdToOg(group)"
                >
                  Copier OD → OG
                </AppButton>
              </div>
            </div>
            <p
              v-if="copiedNotice?.groupKey === group.key"
              role="status"
              aria-live="polite"
              class="text-sm font-medium text-primary"
            >
              <span aria-hidden="true">✓ </span>{{ copiedNotice.message }}
            </p>
            <p
              v-if="mixed.has(group.key)"
              class="rounded-xl border border-warning bg-warning-soft p-3 text-sm font-medium text-ink"
            >
              <span aria-hidden="true">⚠ </span>Échelles différentes dans ce groupe : ses valeurs ne
              sont pas comparables entre elles. Choisissez une seule échelle pour tout le groupe, ou
              gardez-les séparées en connaissance de cause.
            </p>
          </template>
          <template #cellule-WITHOUT="cell">
            <MeasureField
              :label="`${group.title}, sans correction, ${cell.eye}`"
              :model-value="valueOf(group, 'WITHOUT', cell.eye)"
              :control-id="CONTROL_IDS.acuityValue(slotKey(group, 'WITHOUT', cell.eye))"
              :error="cell.error"
              :list="listId(group)"
              :maxlength="100"
              :disabled="props.disabled"
              hide-label-wide
              @update:model-value="setValue(group, 'WITHOUT', cell.eye, $event)"
            />
          </template>
          <template #cellule-WITH="cell">
            <MeasureField
              :label="`${group.title}, avec correction, ${cell.eye}`"
              :model-value="valueOf(group, 'WITH', cell.eye)"
              :control-id="CONTROL_IDS.acuityValue(slotKey(group, 'WITH', cell.eye))"
              :error="cell.error"
              :list="listId(group)"
              :maxlength="100"
              :disabled="props.disabled"
              hide-label-wide
              @update:model-value="setValue(group, 'WITH', cell.eye, $event)"
            />
          </template>
        </OpticalTable>
        <QuickChoices
          :legend="`Valeurs usuelles : touchez une valeur pour remplir ${targetLabel(group)}`"
          :values="quickValues(group)"
          :disabled="props.disabled"
          @pick="pickValue(group, $event)"
        />
      </div>
    </section>
  </div>
</template>
