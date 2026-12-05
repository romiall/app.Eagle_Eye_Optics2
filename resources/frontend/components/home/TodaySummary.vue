<script setup lang="ts">
/**
 * Bandeau « Aujourd’hui » de l'accueil : chiffres du jour civil du cabinet lus sur le serveur,
 * chaque tuile affichée seulement avec son droit ET son module ouvert, comme l'écran de détail où
 * elle mène (et comme la route du serveur, qui revérifie tout) :
 *  - file du jour : `visit.register` ou `agenda.read`, module « today » ;
 *  - montant en caisse (tiroir espèces) : `cash.own_session` ou `cash.manage`, module « sales » ;
 *  - rendez-vous du jour : `agenda.read`, module « agenda » ;
 *  - encaissé net du jour : `finance.global.read` ou `cash.own_session`, module « sales » ;
 *  - alertes de stock bas : `stock.read`, module « stock ».
 * Sans aucune tuile ouverte, rien n'est affiché ni lu. Quand les tuiles ouvertes changent (droits
 * relus avec la session), le bloc des tuiles est remonté et ses lectures recréées.
 */
import { computed } from 'vue'

import { canOnScreen, moduleOpenOnScreen } from '@/app/session'

import TodayFigures from './TodayFigures.vue'

const queue = computed(() => {
  const readable = canOnScreen('visit.register') || canOnScreen('agenda.read')
  return readable && moduleOpenOnScreen('today')
})
const cashDrawer = computed(() => {
  const readable = canOnScreen('cash.own_session') || canOnScreen('cash.manage')
  return readable && moduleOpenOnScreen('sales')
})
const appointments = computed(() => canOnScreen('agenda.read') && moduleOpenOnScreen('agenda'))
const cash = computed(() => {
  const readable = canOnScreen('finance.global.read') || canOnScreen('cash.own_session')
  return readable && moduleOpenOnScreen('sales')
})
const stockAlerts = computed(() => canOnScreen('stock.read') && moduleOpenOnScreen('stock'))
const approvals = computed(() => canOnScreen('approval.decide') && moduleOpenOnScreen('settings'))
const workshop = computed(() => canOnScreen('workshop.manage') && moduleOpenOnScreen('workshop'))
const publicBookings = computed(
  () =>
    (canOnScreen('agenda.write') || canOnScreen('communication.manage')) &&
    moduleOpenOnScreen('communication'),
)
/** Change avec les tuiles ouvertes : le bloc est remonté et ses lectures recréées. */
const shownKey = computed(() =>
  [
    queue.value,
    cashDrawer.value,
    appointments.value,
    cash.value,
    stockAlerts.value,
    approvals.value,
    workshop.value,
    publicBookings.value,
  ].join('-'),
)
</script>

<template>
  <TodayFigures
    v-if="
      queue ||
      cashDrawer ||
      appointments ||
      cash ||
      stockAlerts ||
      approvals ||
      workshop ||
      publicBookings
    "
    :key="shownKey"
    :queue="queue"
    :cash-drawer="cashDrawer"
    :appointments="appointments"
    :cash="cash"
    :stock-alerts="stockAlerts"
    :approvals="approvals"
    :workshop="workshop"
    :public-bookings="publicBookings"
  />
</template>
