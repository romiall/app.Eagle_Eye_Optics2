<script setup lang="ts">
/**
 * Gabarit à deux colonnes des écrans liés aux ventes et à la caisse : contenu principal à gauche,
 * carte verticale « État de la caisse » persistante à droite sur grand écran (`xl:`), au-dessus
 * de façon compacte sur plus petit écran. Les comptes sans droit caisse gardent une seule colonne.
 */
import { computed } from 'vue'

import { canViewCashDrawer } from '@/app/services/cashDrawerState'

import CashStatusSidebar from './CashStatusSidebar.vue'
import DailyCashGateModal from './DailyCashGateModal.vue'

const showSidebar = computed(() => canViewCashDrawer())
</script>

<template>
  <div
    :class="
      showSidebar ? 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_18.5rem] xl:items-start' : 'min-w-0'
    "
  >
    <div class="min-w-0">
      <slot />
    </div>
    <CashStatusSidebar v-if="showSidebar" />
    <DailyCashGateModal v-if="showSidebar" />
  </div>
</template>
