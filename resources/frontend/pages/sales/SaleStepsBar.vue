<script setup lang="ts">
/**
 * Repère des quatre étapes d'une vente : 1. Qui achète, 2. Quoi, 3. Encaissement maintenant et mode,
 * 4. Reçu. Pure mise en forme d'orientation (aucun calcul, aucun statut inventé), lisible dès 360 px.
 */
const props = defineProps<{
  /** Étape en cours (1 à 4). Les étapes précédentes sont montrées comme faites. */
  current: 1 | 2 | 3 | 4
}>()

const STEPS: readonly { number: 1 | 2 | 3 | 4; title: string; hint: string }[] = [
  { number: 1, title: 'Qui achète', hint: 'Patient (existant ou nouveau)' },
  { number: 2, title: 'Quoi', hint: 'Articles, quantités, prix' },
  { number: 3, title: 'Encaissement', hint: 'Montant et mode maintenant' },
  { number: 4, title: 'Reçu', hint: 'Facture figée et reçu' },
]

function stepState(stepNumber: 1 | 2 | 3 | 4): 'done' | 'current' | 'upcoming' {
  if (stepNumber < props.current) return 'done'
  if (stepNumber === props.current) return 'current'
  return 'upcoming'
}
</script>

<template>
  <nav
    aria-label="Étapes de la vente"
    class="rounded-xl border border-line bg-surface p-3 shadow-card"
  >
    <ol class="grid gap-2 sm:grid-cols-4">
      <li
        v-for="step in STEPS"
        :key="step.number"
        :aria-current="stepState(step.number) === 'current' ? 'step' : undefined"
        :class="[
          'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-sm',
          stepState(step.number) === 'current'
            ? 'border-gold bg-primary-soft text-ink'
            : stepState(step.number) === 'done'
              ? 'border-line bg-canvas text-ink'
              : 'border-line bg-surface text-muted',
        ]"
      >
        <span
          aria-hidden="true"
          :class="[
            'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold',
            stepState(step.number) === 'current'
              ? 'bg-primary text-primary-contrast'
              : stepState(step.number) === 'done'
                ? 'border border-gold bg-gold-soft text-gold-ink'
                : 'border border-line bg-canvas text-muted',
          ]"
        >
          {{ stepState(step.number) === 'done' ? '✓' : step.number }}
        </span>
        <span class="min-w-0 leading-tight">
          <span class="block font-semibold text-ink">{{ step.number }}. {{ step.title }}</span>
          <span class="block text-xs text-muted">{{ step.hint }}</span>
        </span>
      </li>
    </ol>
  </nav>
</template>
