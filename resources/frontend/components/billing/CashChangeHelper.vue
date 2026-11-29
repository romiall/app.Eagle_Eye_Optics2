<script setup lang="ts">
/**
 * Aide locale au comptoir pour calculer la monnaie à rendre sur un règlement en espèces.
 * Pure aide visuelle en mémoire : aucun montant saisi ici n'est envoyé au serveur ni enregistré sur la facture.
 */
import { computed, ref, watch } from 'vue'

import MoneyField from '@/components/form/MoneyField.vue'
import { formatMoney } from '@/domain/values/money'

const props = withDefaults(
  defineProps<{
    /** Montant attendu en FCFA (entier > 0). */
    due: number
    /** Identifiant du champ pour éviter toute collision dans la page. */
    controlId?: string
    disabled?: boolean
  }>(),
  { controlId: 'especes-remises', disabled: false },
)

const tendered = ref<number | null>(null)

watch(
  () => props.due,
  () => {
    if (tendered.value !== null && props.due <= 0) tendered.value = null
  },
)

/** Coupures et montants ronds pertinents (FCFA) autour du montant dû. */
const presets = computed<number[]>(() => {
  const base = [5000, 10000, 20000, 50000]
  const due = Math.max(0, Math.round(props.due))
  const candidates = new Set<number>(base.filter((value) => value >= due))
  if (due > 0) {
    const next5k = Math.ceil(due / 5000) * 5000
    const next10k = Math.ceil(due / 10000) * 10000
    if (next5k > due) candidates.add(next5k)
    if (next10k > due) candidates.add(next10k)
  }
  return [...candidates].sort((a, b) => a - b).slice(0, 4)
})

const difference = computed<number | null>(() => {
  if (tendered.value === null || props.due <= 0) return null
  return tendered.value - props.due
})

function setExact(): void {
  tendered.value = props.due
}

function reset(): void {
  tendered.value = null
}

defineExpose({ reset })
</script>

<template>
  <div
    v-if="props.due > 0"
    class="space-y-3 rounded-xl border border-dashed border-line bg-canvas p-3"
    role="group"
    aria-label="Calculateur de rendu de monnaie"
  >
    <p class="text-sm font-semibold text-ink">Calculateur de rendu de monnaie (aide locale)</p>
    <MoneyField
      v-model="tendered"
      label="Espèces remises par le client"
      field="cash_tendered"
      hint="Aide au comptoir seulement : ce montant n’est pas enregistré sur la facture."
      :control-id="props.controlId"
      :disabled="props.disabled"
    />
    <div class="flex flex-wrap gap-2">
      <button
        type="button"
        :disabled="props.disabled"
        class="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink hover:border-gold hover:bg-primary-soft disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-ink"
        @click="setExact"
      >
        Compte exact ({{ formatMoney(props.due) }})
      </button>
      <button
        v-for="amount in presets"
        :key="amount"
        type="button"
        :disabled="props.disabled"
        class="inline-flex min-h-11 items-center rounded-lg border border-line bg-surface px-3 text-sm font-medium tabular-nums text-ink hover:border-gold hover:bg-primary-soft disabled:cursor-not-allowed disabled:bg-disabled disabled:text-disabled-ink"
        @click="tendered = amount"
      >
        {{ formatMoney(amount) }}
      </button>
    </div>
    <p
      v-if="difference !== null"
      role="status"
      aria-live="polite"
      :class="[
        'rounded-lg border px-3 py-2 text-base font-semibold tabular-nums',
        difference >= 0
          ? 'border-accent bg-accent-soft text-ink'
          : 'border-warning bg-warning-soft text-ink',
      ]"
    >
      <template v-if="difference >= 0">Monnaie à rendre : {{ formatMoney(difference) }}</template>
      <template v-else>Manque : {{ formatMoney(Math.abs(difference)) }}</template>
    </p>
  </div>
</template>
