<script setup lang="ts">
/**
 * Carte verticale persistante « État de la caisse » : affichée à droite de tous les écrans liés
 * aux ventes et à l’argent (nouvelle vente, liste des ventes, fiche facture/encaissement, caisse)
 * sans jamais bloquer le travail. Montre en direct si la caisse est ouverte ou fermée, les espèces
 * attendues dans le tiroir, le fond d’ouverture et les entrées/sorties de la session.
 */
import { computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'

import { civilDayOfInstant, clinicToday, formatInstantFr, formatTimeFr } from '@/app/clinicTime'
import { canViewCashDrawer, cashDrawer, refreshCashDrawer } from '@/app/services/cashDrawerState'
import { session as appSession } from '@/app/session'
import StatusChip from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import { formatMoney } from '@/pages/sales/format'

const route = useRoute()

const visible = computed(() => canViewCashDrawer())
const state = cashDrawer
const onCashPage = computed(() => route?.name === 'caisse')
const sessionFromPreviousDay = computed(() => {
  const openSession = state.value.session
  if (openSession === null) return false
  return civilDayOfInstant(openSession.opened_at) < clinicToday().toString()
})

onMounted(() => {
  if (visible.value) void refreshCashDrawer()
})

watch(
  () => [appSession.status, appSession.account?.id, route?.fullPath ?? ''],
  () => {
    if (visible.value) void refreshCashDrawer()
  },
)

function reload(): void {
  void refreshCashDrawer({ force: true })
}
</script>

<template>
  <aside
    v-if="visible"
    aria-label="État de la caisse"
    class="card space-y-3.5 border-l-4 border-l-gold p-4 xl:sticky xl:top-20"
  >
    <div class="flex items-start justify-between gap-2">
      <div class="flex items-center gap-2">
        <span
          aria-hidden="true"
          class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-gold-soft text-gold-ink"
        >
          <AppIcon name="cash" :size="18" />
        </span>
        <div class="min-w-0">
          <h2 class="text-sm font-semibold text-ink">État de la caisse</h2>
          <p v-if="state.serverAsOf" class="text-xs text-muted">
            Lu à {{ formatTimeFr(state.serverAsOf) }}
          </p>
        </div>
      </div>
      <StatusChip
        v-if="state.loaded && !state.unavailable"
        :tone="state.session ? 'success' : 'warning'"
      >
        {{ state.session ? 'Ouverte' : 'Fermée' }}
      </StatusChip>
    </div>

    <p
      v-if="!state.loaded || (state.loading && state.session === null && !state.unavailable)"
      class="text-sm text-muted"
    >
      Lecture de la caisse en cours…
    </p>

    <div
      v-else-if="state.unavailable"
      class="space-y-2 rounded-lg border border-warning bg-warning-soft p-3 text-sm text-ink"
    >
      <p class="font-medium">État de caisse indisponible</p>
      <p class="text-xs text-muted">Le serveur n’a pas répondu : aucun montant n’est supposé.</p>
    </div>

    <template v-else-if="state.session">
      <div class="rounded-xl border border-line bg-canvas p-3">
        <p class="text-xs font-medium text-muted">Espèces dans le tiroir</p>
        <p class="mt-0.5 text-2xl font-bold tabular-nums text-ink" data-caisse-carte="solde">
          {{ formatMoney(state.drawerAmount ?? state.session.theoretical_cash) }}
        </p>
        <p v-if="state.localDelta !== 0" class="mt-1 text-xs text-muted">
          Inclut les opérations enregistrées sur ce poste en attente de synchronisation.
        </p>
      </div>

      <dl class="space-y-1.5 text-sm">
        <div class="flex items-baseline justify-between gap-2">
          <dt class="text-muted">Fond d’ouverture</dt>
          <dd class="font-medium tabular-nums text-ink">
            {{ formatMoney(state.session.opening_amount) }}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <dt class="text-muted">Entrées espèces</dt>
          <dd class="font-semibold tabular-nums text-accent">
            +
            {{
              formatMoney(
                state.summary ? state.summary.cashEntriesTotal : state.session.collected_cash,
              )
            }}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <dt class="text-muted">Sorties espèces</dt>
          <dd class="font-semibold tabular-nums text-danger">
            −
            {{
              formatMoney(
                state.summary ? state.summary.cashExitsTotal : state.session.refunded_cash,
              )
            }}
          </dd>
        </div>
      </dl>

      <p class="text-xs text-muted">Ouverte le {{ formatInstantFr(state.session.opened_at) }}</p>
      <p
        v-if="sessionFromPreviousDay"
        class="rounded-lg border border-warning bg-warning-soft px-2.5 py-2 text-xs font-medium text-warning-ink"
      >
        Session d’une journée précédente — à clôturer avant d’ouvrir celle d’aujourd’hui.
      </p>
    </template>

    <template v-else>
      <div class="space-y-2 rounded-xl border border-warning bg-warning-soft p-3 text-sm text-ink">
        <p class="font-semibold">Session de caisse fermée</p>
        <p class="text-xs text-muted">
          Ouvrez la caisse et confirmez le fond de tiroir avant tout encaissement ou sortie en
          espèces.
        </p>
        <p v-if="state.lastClosed && state.lastClosed.counted_amount !== null" class="text-xs">
          Dernière clôture :
          <strong class="tabular-nums">{{ formatMoney(state.lastClosed.counted_amount) }}</strong>
        </p>
      </div>
    </template>

    <div class="flex flex-wrap gap-2 border-t border-line pt-3">
      <LinkButton
        v-if="!onCashPage"
        :to="{ name: 'caisse' }"
        :variant="state.session ? 'secondary' : 'primary'"
        size="sm"
        class="flex-1"
      >
        Aller à la caisse
      </LinkButton>
      <AppButton
        variant="ghost"
        size="sm"
        :pending="state.loading"
        pending-label="…"
        accessible-name="Actualiser l’état de la caisse"
        @click="reload"
      >
        <AppIcon name="refresh" :size="16" />
        <span :class="onCashPage ? '' : 'sr-only'">Actualiser la caisse</span>
      </AppButton>
    </div>
  </aside>
</template>
