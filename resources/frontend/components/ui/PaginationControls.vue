<script setup lang="ts">
/**
 * Pagination serveur (fichier 04 : « pagination serveur »). Dit la page et le total en toutes
 * lettres, « Page précédente » et « Page suivante » sont de vrais boutons de 44 px, désactivés aux
 * bornes et pendant une lecture. Rien n'est affiché pour une seule page. Le composant ne lit rien :
 * il demande une page à l'écran, qui la lit.
 */
import { computed } from 'vue'

import AppButton from './AppButton.vue'

const props = withDefaults(
  defineProps<{
    currentPage: number
    lastPage: number
    total: number
    busy?: boolean
    label?: string
    /** Ce que le total dénombre : « résultats » (recherche), « visites » (file du jour). */
    unit?: string
  }>(),
  { busy: false, label: 'Pagination des résultats', unit: 'résultats' },
)

const emit = defineEmits<{ page: [page: number] }>()

const hasPrevious = computed(() => props.currentPage > 1)
const hasNext = computed(() => props.currentPage < props.lastPage)

type PageToken = number | 'ellipsis'

/** Fenêtre compacte autour de la page active (`1 … n-1 [n] n+1 … last`) dès 4 pages. */
const pageTokens = computed<PageToken[]>(() => {
  if (props.lastPage <= 3) return []
  const pages = new Set<number>([1, props.lastPage])
  for (let p = props.currentPage - 1; p <= props.currentPage + 1; p += 1) {
    if (p >= 1 && p <= props.lastPage) pages.add(p)
  }
  const sorted = [...pages].sort((a, b) => a - b)
  const tokens: PageToken[] = []
  let previous = 0
  for (const page of sorted) {
    if (previous > 0 && page - previous > 1) tokens.push('ellipsis')
    tokens.push(page)
    previous = page
  }
  return tokens
})
</script>

<template>
  <nav v-if="props.lastPage > 1" :aria-label="props.label" class="space-y-2">
    <p class="text-sm text-muted">
      Page {{ props.currentPage }} sur {{ props.lastPage }} · {{ props.total }} {{ props.unit }}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <AppButton
        variant="secondary"
        :disabled="!hasPrevious || props.busy"
        @click="emit('page', props.currentPage - 1)"
        >Page précédente</AppButton
      >
      <template v-for="(token, index) in pageTokens" :key="`${token}-${index}`">
        <span
          v-if="token === 'ellipsis'"
          aria-hidden="true"
          class="flex min-h-11 items-center px-1 text-sm text-muted"
          >…</span
        >
        <AppButton
          v-else
          :variant="token === props.currentPage ? 'primary' : 'secondary'"
          :disabled="props.busy || token === props.currentPage"
          :accessible-name="`Page ${token}`"
          :current="token === props.currentPage ? 'page' : undefined"
          class="min-w-11 px-3 tabular-nums"
          @click="emit('page', token)"
          >{{ token }}</AppButton
        >
      </template>
      <AppButton
        variant="secondary"
        :disabled="!hasNext || props.busy"
        @click="emit('page', props.currentPage + 1)"
        >Page suivante</AppButton
      >
    </div>
  </nav>
</template>
