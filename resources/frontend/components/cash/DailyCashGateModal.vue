<script setup lang="ts">
/**
 * Contrôle matinal guidé d’ouverture de caisse (Lot 3) :
 * - Si une session ouverte d’un jour civil précédent est toujours en cours, guide vers sa clôture
 *   avant toute nouvelle journée (hors page « Caisse », où un bandeau intégré accompagne la clôture).
 * - À partir de 07h00 (heure du cabinet), si aucune session n’est ouverte et que la dernière clôture
 *   date d’un jour précédent, rappelle le montant compté à cette clôture et propose soit de le
 *   confirmer en un clic, soit de l’ajuster avant d’ouvrir la caisse.
 * - Un accès discret « Continuer sans ouvrir (autres modes) » évite tout blocage pour Mobile Money,
 *   virement, chèque ou consultation.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { civilDayOfInstant, clinicClock, formatInstantFr } from '@/app/clinicTime'
import {
  cashDrawer,
  dismissMorningCashGateForToday,
  refreshCashDrawer,
} from '@/app/services/cashDrawerState'
import { useMutation } from '@/app/services/useMutation'
import {
  canOnScreen,
  moduleOpenOnScreen,
  revalidateSession,
  session as appSession,
} from '@/app/session'
import MoneyField from '@/components/form/MoneyField.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import { buildOpenSessionPayload } from '@/domain/billing/cash'
import { currentInstant } from '@/domain/patients/visits'
import { formatMoney } from '@/pages/sales/format'

const MORNING_START_MINUTES = 7 * 60

const route = useRoute()
const router = useRouter()
const baseId = useId()
const titleId = `${baseId}-titre`
const bodyId = `${baseId}-texte`

const dialog = ref<HTMLDialogElement | null>(null)
const amountField = ref<{ commit: () => boolean } | null>(null)
const openMutation = useMutation()

const nowMs = ref(Date.now())
const adjusting = ref(false)
const adjustedAmount = ref<number | null>(null)
const amountError = ref<string | null>(null)
const serverError = ref<string | null>(null)
const staleDismissed = ref(false)

let clockTimer: ReturnType<typeof setInterval> | null = null

const clock = computed(() => {
  // Dépend de nowMs et de l’état du tiroir pour refléter l’heure courante du cabinet.
  void cashDrawer.value.serverAsOf
  return clinicClock(nowMs.value)
})

const eligible = computed(
  () =>
    appSession.status === 'authenticated' &&
    moduleOpenOnScreen('sales') &&
    canOnScreen('cash.own_session') &&
    cashDrawer.value.loaded &&
    !cashDrawer.value.unavailable,
)

const gateMode = computed<'stale-open' | 'morning-open' | null>(() => {
  if (!eligible.value) return null
  const current = cashDrawer.value.session
  const today = clock.value.day

  if (current !== null) {
    if (
      civilDayOfInstant(current.opened_at) < today &&
      route?.name !== 'caisse' &&
      !staleDismissed.value
    ) {
      return 'stale-open'
    }
    return null
  }

  const lastClosed = cashDrawer.value.lastClosed
  const lastClosedSessionDay =
    lastClosed === null ? null : civilDayOfInstant(lastClosed.opened_at ?? lastClosed.closed_at)
  if (
    lastClosed !== null &&
    lastClosedSessionDay !== null &&
    lastClosedSessionDay < today &&
    clock.value.minutesSinceMidnight >= MORNING_START_MINUTES &&
    cashDrawer.value.morningGateDismissedDay !== today
  ) {
    return 'morning-open'
  }
  return null
})

const open = computed(() => gateMode.value !== null)
const pending = computed(() => openMutation.state.value === 'saving')

async function showDialog(): Promise<void> {
  const element = dialog.value
  if (element === null) return
  if (!element.open) {
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
  }
  await nextTick()
  element.focus()
}

function hideDialog(): void {
  const element = dialog.value
  if (element !== null && element.open) {
    if (typeof element.close === 'function') element.close()
    else element.removeAttribute('open')
  }
}

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      adjusting.value = false
      adjustedAmount.value = cashDrawer.value.lastClosed?.counted_amount ?? null
      amountError.value = null
      serverError.value = null
      void showDialog()
    } else {
      hideDialog()
    }
  },
  { flush: 'post' },
)

watch(
  () => appSession.account?.id,
  () => {
    staleDismissed.value = false
  },
)

onMounted(() => {
  nowMs.value = Date.now()
  if (open.value) void showDialog()
  clockTimer = setInterval(() => {
    nowMs.value = Date.now()
  }, 60_000)
})

onBeforeUnmount(() => {
  if (clockTimer !== null) {
    clearInterval(clockTimer)
    clockTimer = null
  }
  if (open.value) hideDialog()
})

function startAdjusting(): void {
  adjusting.value = true
  adjustedAmount.value = cashDrawer.value.lastClosed?.counted_amount ?? 0
  amountError.value = null
  serverError.value = null
}

function cancelAdjusting(): void {
  adjusting.value = false
  amountError.value = null
  serverError.value = null
}

async function submitOpen(amount: number): Promise<void> {
  const lastClosed = cashDrawer.value.lastClosed
  if (pending.value || lastClosed === null) return
  amountError.value = null
  serverError.value = null
  if (openMutation.state.value === 'synced') openMutation.reset()

  const outcome = await openMutation.submit({
    name: 'OpenCashSession',
    payload: buildOpenSessionPayload({
      cashSessionId: openMutation.effectId('cash_session_id'),
      cashRegisterId: lastClosed.cash_register_id,
      openingAmount: amount,
      openedAt: currentInstant(),
    }),
  })

  if (outcome.kind === 'synced') {
    await refreshCashDrawer({ force: true })
    return
  }
  if (outcome.kind === 'refused' || outcome.kind === 'conflict') {
    if (outcome.error.code === 'STATE_TRANSITION_REFUSED') {
      await refreshCashDrawer({ force: true })
      return
    }
    const fieldMsg = outcome.error.fields['opening_amount']?.[0]
    if (fieldMsg !== undefined) amountError.value = fieldMsg
    serverError.value = outcome.error.message
    return
  }
  if (outcome.kind === 'session-expired' || outcome.kind === 'reauthentication-required') {
    void revalidateSession().catch(() => undefined)
    return
  }
  serverError.value =
    openMutation.failureMessage.value ??
    'Impossible d’ouvrir la caisse pour le moment. Réessayez ou ouvrez-la depuis l’écran Caisse.'
}

async function confirmExactAmount(): Promise<void> {
  const lastClosed = cashDrawer.value.lastClosed
  if (lastClosed === null) return
  await submitOpen(lastClosed.counted_amount)
}

async function confirmAdjustedAmount(): Promise<void> {
  const committed = amountField.value?.commit() ?? true
  if (!committed || adjustedAmount.value === null) {
    amountError.value = 'Saisissez le montant réellement présent dans le tiroir (0 FCFA si vide).'
    return
  }
  await submitOpen(adjustedAmount.value)
}

function continueWithoutOpening(): void {
  if (pending.value) return
  dismissMorningCashGateForToday()
}

function goToCloseYesterday(): void {
  staleDismissed.value = false
  void router.push({ name: 'caisse' })
}

function dismissStaleForNow(): void {
  staleDismissed.value = true
}

function onCancel(event: Event): void {
  // Sur le contrôle matinal, on évite la fermeture accidentelle par Échap : les actions explicites restent visibles.
  event.preventDefault()
  if (gateMode.value === 'stale-open') {
    dismissStaleForNow()
  }
}

function onClose(): void {
  if (!open.value) return
  if (pending.value || gateMode.value === 'morning-open') {
    void showDialog()
  } else {
    dismissStaleForNow()
  }
}
</script>

<template>
  <dialog
    ref="dialog"
    :aria-labelledby="titleId"
    :aria-describedby="bodyId"
    tabindex="-1"
    data-caisse-routine="modale"
    class="m-auto max-h-[calc(100vh-2rem)] w-[min(34rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-t-4 border-line border-t-gold bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/40"
    @cancel="onCancel"
    @close="onClose"
  >
    <div v-if="gateMode === 'stale-open' && cashDrawer.session" class="space-y-4 p-5">
      <div class="flex items-start gap-3">
        <span
          aria-hidden="true"
          class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-ink"
        >
          <AppIcon name="cash" :size="20" />
        </span>
        <div>
          <h2 :id="titleId" class="text-lg font-semibold text-ink">
            Clôturer la caisse d’une journée précédente
          </h2>
          <p class="text-sm text-muted">
            Session ouverte le {{ formatInstantFr(cashDrawer.session.opened_at) }}
          </p>
        </div>
      </div>

      <div :id="bodyId" class="space-y-3 text-sm text-ink">
        <p>
          La session de caisse ouverte le
          <strong>{{ formatInstantFr(cashDrawer.session.opened_at) }}</strong> est encore ouverte
          (espèces attendues :
          <strong class="tabular-nums">{{
            formatMoney(cashDrawer.session.theoretical_cash)
          }}</strong
          >).
        </p>
        <p class="text-muted">
          Clôturez d’abord cette session pour enregistrer le comptage de fin de journée, puis ouvrez
          la caisse d’aujourd’hui.
        </p>
      </div>

      <div class="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
        <AppButton variant="ghost" @click="dismissStaleForNow">Rester sur cette page</AppButton>
        <AppButton variant="primary" @click="goToCloseYesterday">
          Aller clôturer la caisse
        </AppButton>
      </div>
    </div>

    <div v-else-if="gateMode === 'morning-open' && cashDrawer.lastClosed" class="space-y-4 p-5">
      <div class="flex items-start gap-3">
        <span
          aria-hidden="true"
          class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-gold-soft text-gold-ink"
        >
          <AppIcon name="cash" :size="20" />
        </span>
        <div>
          <h2 :id="titleId" class="text-lg font-semibold text-ink">Ouvrir la caisse du jour</h2>
          <p class="text-sm text-muted">
            Dernière clôture : {{ formatInstantFr(cashDrawer.lastClosed.closed_at) }}
          </p>
        </div>
      </div>

      <div :id="bodyId" class="space-y-4 text-sm text-ink">
        <p>
          La caisse a été clôturée à
          <strong class="tabular-nums">{{
            formatMoney(cashDrawer.lastClosed.counted_amount)
          }}</strong
          >. Confirmez-vous ce montant trouvé dans le tiroir ce matin, ou a-t-il changé ?
        </p>

        <div v-if="!adjusting" class="rounded-xl border border-line bg-canvas p-4 text-center">
          <p class="text-xs font-medium text-muted">Montant compté à la dernière clôture</p>
          <p class="mt-1 text-2xl font-bold tabular-nums text-ink">
            {{ formatMoney(cashDrawer.lastClosed.counted_amount) }}
          </p>
        </div>

        <form v-else novalidate class="space-y-3" @submit.prevent="confirmAdjustedAmount">
          <MoneyField
            ref="amountField"
            v-model="adjustedAmount"
            label="Montant trouvé dans le tiroir ce matin (FCFA)"
            field="opening_amount"
            hint="Indiquez les espèces réellement présentes dans le tiroir (0 FCFA si vide)."
            :error="amountError"
            required
            control-id="ouverture-matin-montant"
          />
        </form>

        <p v-if="serverError" role="alert" class="text-sm font-medium text-danger">
          {{ serverError }}
        </p>
      </div>

      <div class="space-y-3 border-t border-line pt-4">
        <div v-if="!adjusting" class="flex flex-wrap gap-2">
          <AppButton
            variant="primary"
            :pending="pending"
            pending-label="Ouverture en cours…"
            class="flex-1"
            @click="confirmExactAmount"
          >
            Confirmer {{ formatMoney(cashDrawer.lastClosed.counted_amount) }} et ouvrir la caisse
          </AppButton>
          <AppButton variant="secondary" :disabled="pending" @click="startAdjusting">
            Ajuster le montant
          </AppButton>
        </div>
        <div v-else class="flex flex-wrap gap-2">
          <AppButton
            variant="primary"
            :pending="pending"
            pending-label="Ouverture en cours…"
            class="flex-1"
            @click="confirmAdjustedAmount"
          >
            Confirmer le montant ajusté et ouvrir la caisse
          </AppButton>
          <AppButton variant="secondary" :disabled="pending" @click="cancelAdjusting">
            Revenir à {{ formatMoney(cashDrawer.lastClosed.counted_amount) }}
          </AppButton>
        </div>

        <div class="flex justify-end">
          <AppButton variant="ghost" size="sm" :disabled="pending" @click="continueWithoutOpening">
            Continuer sans ouvrir (autres modes)
          </AppButton>
        </div>
      </div>
    </div>
  </dialog>
</template>
