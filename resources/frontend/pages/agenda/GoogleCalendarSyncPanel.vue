<script setup lang="ts">
/**
 * Connexion OAuth 2.0 en un clic et synchronisation Google Agenda directement depuis l’Agenda.
 * - Déconnecté : un seul bouton « Connecter Google Agenda » lance le flux Google OAuth 2.0.
 * - Connecté : affiche le compte Google lié, l’agenda cible (modifiable si plusieurs agendas),
 *   la dernière synchronisation, et les actions « Synchroniser » et « Déconnecter ».
 * - Aucune donnée médicale ne quitte l’application : seuls l’horaire, la prestation et la référence
 *   du rendez-vous sont synchronisés.
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { ApiError, NetworkUnavailable } from '@/app/api'
import { formatInstantFr } from '@/app/clinicTime'
import {
  disconnectGoogleCalendar,
  getGoogleCalendarStatus,
  type GoogleCalendarStatus,
  newIdempotencyKey,
  selectGoogleCalendar,
  startGoogleCalendarOAuth,
  syncGoogleCalendar,
} from '@/app/services/communication'
import { canOnScreen } from '@/app/session'
import ConfirmDialog from '@/components/feedback/ConfirmDialog.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    returnTo?: string
  }>(),
  {
    returnTo: '/agenda',
  },
)

const emit = defineEmits<{
  synced: []
}>()

const route = useRoute()
const router = useRouter()

const status = ref<GoogleCalendarStatus | null>(null)
const connecting = ref(false)
const syncing = ref(false)
const switchingCalendar = ref(false)
const disconnecting = ref(false)
const disconnectDialogOpen = ref(false)
const showSetupDetails = ref(false)
const feedback = ref<{
  state: 'success' | 'error' | 'conflict'
  title: string
  detail?: string
} | null>(null)

const canManage = computed(() => canOnScreen('agenda.write') || canOnScreen('integration.manage'))
const isIntegrationAdmin = computed(() => canOnScreen('integration.manage'))

const shouldRender = computed(() => {
  if (status.value === null) return false
  if (status.value.mode === 'disabled') return false
  if (!status.value.connected && !canManage.value) return false
  return true
})

const needsReconnect = computed(() => {
  const code = status.value?.last_error_code ?? ''
  return (
    code === 'GOOGLE_TOKEN_EXPIRED' || code === 'GOOGLE_HTTP_401' || code === 'MISSING_CREDENTIALS'
  )
})

const statusChip = computed<{ tone: ChipTone; icon: string; label: string }>(() => {
  if (!status.value?.connected) {
    return { tone: 'neutral', icon: 'cloud-off', label: 'Non connecté' }
  }
  if (needsReconnect.value) {
    return { tone: 'danger', icon: 'alert', label: 'Reconnexion requise' }
  }
  if (status.value.has_conflicts) {
    return { tone: 'warning', icon: 'alert', label: 'Conflit détecté' }
  }
  if (status.value.last_error_code) {
    return { tone: 'warning', icon: 'alert', label: 'Synchronisation à vérifier' }
  }
  return { tone: 'success', icon: 'check-circle', label: 'Synchronisé' }
})

const errorHint = computed<string | null>(() => {
  const code = status.value?.last_error_code
  if (!code) return null
  if (
    code === 'GOOGLE_TOKEN_EXPIRED' ||
    code === 'GOOGLE_HTTP_401' ||
    code === 'MISSING_CREDENTIALS'
  ) {
    return 'L’autorisation Google a expiré : cliquez sur « Reconnecter Google Agenda » pour rétablir la synchronisation.'
  }
  if (code === 'CALENDAR_CONFLICT_DETECTED') {
    return 'Un événement de votre Google Agenda chevauche un rendez-vous du cabinet.'
  }
  if (code === 'GOOGLE_TIMEOUT') {
    return 'Google Agenda n’a pas répondu à temps lors de la dernière synchronisation. Cliquez sur « Synchroniser » pour réessayer.'
  }
  return `Dernière synchronisation incomplète (${code}). Cliquez sur « Synchroniser » pour réessayer.`
})

async function loadStatus(): Promise<void> {
  try {
    const outcome = await getGoogleCalendarStatus()
    status.value = outcome.data
  } catch {
    // Discret si la route n'est pas disponible ou si le profil n'y a pas accès.
    status.value = null
  }
}

function consumeCallbackNotice(): void {
  const googleParam = route.query['google']
  if (typeof googleParam !== 'string') return

  const reason = typeof route.query['reason'] === 'string' ? route.query['reason'] : null
  const syncedRaw = typeof route.query['synced'] === 'string' ? Number(route.query['synced']) : 0

  if (googleParam === 'connected') {
    const detail =
      Number.isFinite(syncedRaw) && syncedRaw > 0
        ? `${syncedRaw} rendez-vous déjà synchronisé(s) vers votre Google Agenda.`
        : 'Les rendez-vous avec les clients sont désormais synchronisés automatiquement avec votre Google Agenda.'
    feedback.value = {
      state: 'success',
      title: 'Google Agenda connecté',
      detail,
    }
  } else if (googleParam === 'error') {
    const messageByReason: Record<string, string> = {
      access_denied: 'Vous avez annulé l’autorisation sur Google. Aucun compte n’a été connecté.',
      expired_state:
        'La demande de connexion Google a expiré. Cliquez de nouveau sur « Connecter Google Agenda ».',
      invalid_state:
        'La demande de connexion Google est invalide. Cliquez de nouveau sur « Connecter Google Agenda ».',
      token_exchange_failed:
        'Google n’a pas validé l’échange de jeton. Vérifiez la configuration OAuth et réessayez.',
      unauthorized: 'Votre compte ne dispose pas des droits requis pour connecter Google Agenda.',
    }
    feedback.value = {
      state: reason === 'access_denied' ? 'conflict' : 'error',
      title: 'Connexion Google Agenda non finalisée',
      detail:
        (reason ? messageByReason[reason] : null) ??
        'La connexion au compte Google n’a pas pu aboutir. Réessayez.',
    }
  }

  const nextQuery = { ...route.query }
  delete nextQuery['google']
  delete nextQuery['reason']
  delete nextQuery['synced']
  void router.replace({ query: nextQuery })
}

async function connectGoogle(): Promise<void> {
  if (connecting.value) return
  feedback.value = null

  if (status.value && !status.value.oauth_configured && status.value.mode === 'live') {
    showSetupDetails.value = true
    feedback.value = {
      state: 'conflict',
      title: 'Identifiants Google OAuth manquants sur le serveur',
      detail:
        'Configurez EEO_GOOGLE_CLIENT_ID et EEO_GOOGLE_CLIENT_SECRET sur le serveur pour activer la connexion directe avec Google.',
    }
    return
  }

  connecting.value = true
  try {
    const result = await startGoogleCalendarOAuth(props.returnTo)
    window.location.assign(result.authorization_url)
  } catch (failure) {
    connecting.value = false
    if (failure instanceof NetworkUnavailable) {
      feedback.value = {
        state: 'error',
        title: 'Serveur indisponible',
        detail: 'Impossible de contacter le serveur pour démarrer la connexion Google.',
      }
      return
    }
    if (failure instanceof ApiError) {
      if (failure.status === 503) {
        showSetupDetails.value = true
      }
      feedback.value = {
        state: 'error',
        title: 'Connexion Google impossible',
        detail: failure.message,
      }
      return
    }
    throw failure
  }
}

async function syncNow(): Promise<void> {
  if (syncing.value) return
  syncing.value = true
  feedback.value = null
  try {
    const result = await syncGoogleCalendar({ full_resync: false }, newIdempotencyKey())
    await loadStatus()
    emit('synced')
    feedback.value = {
      state: result.conflicts > 0 ? 'conflict' : 'success',
      title:
        result.conflicts > 0
          ? `Synchronisation terminée avec ${result.conflicts} conflit(s) détecté(s)`
          : 'Google Agenda synchronisé',
      detail: `${result.pushed_appointments} rendez-vous envoyé(s), ${result.pulled_blocks} plage(s) Google importée(s).`,
    }
  } catch (failure) {
    if (failure instanceof NetworkUnavailable) {
      feedback.value = {
        state: 'error',
        title: 'Serveur indisponible',
        detail: 'La synchronisation Google Agenda n’a pas pu être lancée.',
      }
      return
    }
    if (failure instanceof ApiError) {
      feedback.value = {
        state: 'error',
        title: 'Échec de la synchronisation Google',
        detail: failure.message,
      }
      return
    }
    throw failure
  } finally {
    syncing.value = false
  }
}

async function onCalendarChange(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement
  const nextId = select.value
  if (!nextId || switchingCalendar.value || nextId === status.value?.account?.calendar_id) return

  switchingCalendar.value = true
  feedback.value = null
  try {
    status.value = await selectGoogleCalendar(nextId)
    emit('synced')
    feedback.value = {
      state: 'success',
      title: 'Agenda Google mis à jour',
      detail: `Les rendez-vous sont désormais synchronisés avec « ${status.value.account?.calendar_label ?? nextId} ».`,
    }
  } catch (failure) {
    if (failure instanceof ApiError) {
      feedback.value = {
        state: 'error',
        title: 'Changement d’agenda impossible',
        detail: failure.message,
      }
      return
    }
    if (failure instanceof NetworkUnavailable) {
      feedback.value = {
        state: 'error',
        title: 'Serveur indisponible',
        detail: 'Impossible de changer l’agenda cible pour le moment.',
      }
      return
    }
    throw failure
  } finally {
    switchingCalendar.value = false
  }
}

async function confirmDisconnect(): Promise<void> {
  if (disconnecting.value) return
  disconnecting.value = true
  feedback.value = null
  try {
    status.value = await disconnectGoogleCalendar()
    disconnectDialogOpen.value = false
    feedback.value = {
      state: 'success',
      title: 'Google Agenda déconnecté',
      detail:
        'Le compte Google a été déconnecté. Tous les rendez-vous enregistrés dans le cabinet restent conservés.',
    }
  } catch (failure) {
    disconnectDialogOpen.value = false
    if (failure instanceof ApiError) {
      feedback.value = {
        state: 'error',
        title: 'Déconnexion impossible',
        detail: failure.message,
      }
      return
    }
    if (failure instanceof NetworkUnavailable) {
      feedback.value = {
        state: 'error',
        title: 'Serveur indisponible',
        detail: 'Impossible de déconnecter Google Agenda pour le moment.',
      }
      return
    }
    throw failure
  } finally {
    disconnecting.value = false
  }
}

onMounted(() => {
  consumeCallbackNotice()
  void loadStatus()
})
</script>

<template>
  <div v-if="shouldRender || feedback" class="space-y-3">
    <StateMessage v-if="feedback" :state="feedback.state" :title="feedback.title">
      <p v-if="feedback.detail">{{ feedback.detail }}</p>
    </StateMessage>

    <div
      v-if="shouldRender && status"
      role="region"
      aria-label="Synchronisation Google Agenda"
      class="card flex flex-col gap-3 p-4 sm:p-5"
    >
      <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex items-start gap-3">
          <span
            aria-hidden="true"
            class="flex size-10 shrink-0 items-center justify-center rounded-xl border border-line bg-primary-soft text-primary"
          >
            <AppIcon name="calendar" :size="20" />
          </span>
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-base font-semibold text-ink">Google Agenda</h2>
              <StatusChip :tone="statusChip.tone" :icon="statusChip.icon">{{
                statusChip.label
              }}</StatusChip>
              <StatusChip v-if="status.mode === 'fake'" tone="gold">Mode simulation</StatusChip>
            </div>

            <template v-if="status.connected && status.account">
              <p class="text-sm text-ink">
                Compte lié :
                <strong class="font-semibold">{{ status.account.email }}</strong>
                <span class="text-muted">
                  · {{ status.linked_resources_count }} ressource(s) synchronisée(s)
                </span>
              </p>
              <p class="text-xs text-muted">
                <span v-if="status.last_sync_at">
                  Dernière synchronisation : {{ formatInstantFr(status.last_sync_at) }}
                </span>
                <span v-else>Synchronisation automatique active à chaque rendez-vous.</span>
                <span> · Zéro donnée médicale envoyée à Google.</span>
              </p>
            </template>

            <p v-else class="text-sm text-muted">
              Connectez votre compte Google en un clic pour synchroniser automatiquement les
              rendez-vous avec les clients dans votre Google Agenda (sans aucune donnée médicale).
            </p>
          </div>
        </div>

        <div v-if="canManage" class="flex flex-wrap items-center gap-2">
          <template v-if="!status.connected">
            <AppButton variant="secondary" :disabled="connecting" @click="connectGoogle">
              <AppIcon name="external-link" />
              {{ connecting ? 'Redirection vers Google…' : 'Connecter Google Agenda' }}
            </AppButton>
          </template>

          <template v-else>
            <AppButton
              v-if="needsReconnect"
              variant="primary"
              :disabled="connecting"
              @click="connectGoogle"
            >
              <AppIcon name="external-link" />
              {{ connecting ? 'Redirection…' : 'Reconnecter Google Agenda' }}
            </AppButton>

            <AppButton
              variant="secondary"
              :disabled="syncing || switchingCalendar"
              accessible-name="Synchroniser Google Agenda"
              @click="syncNow"
            >
              <AppIcon name="refresh" />
              {{ syncing ? 'Synchronisation…' : 'Synchroniser' }}
            </AppButton>

            <AppButton
              variant="ghost"
              :disabled="disconnecting"
              accessible-name="Déconnecter Google Agenda"
              @click="disconnectDialogOpen = true"
            >
              <AppIcon name="x" />
              Déconnecter
            </AppButton>
          </template>
        </div>
      </div>

      <div
        v-if="
          status.connected &&
          status.account &&
          canManage &&
          status.account.available_calendars.length > 1
        "
        class="flex flex-col gap-2 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-between"
      >
        <label for="google-calendar-target" class="text-sm font-medium text-ink">
          Agenda Google cible
        </label>
        <select
          id="google-calendar-target"
          :value="status.account.calendar_id"
          :disabled="switchingCalendar || syncing"
          class="min-h-11 rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-primary focus:outline-none sm:min-w-72"
          @change="onCalendarChange"
        >
          <option
            v-for="calendar in status.account.available_calendars"
            :key="calendar.id"
            :value="calendar.id"
          >
            {{ calendar.summary }}
          </option>
        </select>
      </div>

      <p
        v-if="status.connected && errorHint"
        role="alert"
        class="rounded-lg border border-warning bg-warning-soft px-3 py-2 text-sm text-ink"
      >
        {{ errorHint }}
      </p>

      <div
        v-if="showSetupDetails && !status.oauth_configured && status.mode === 'live'"
        class="space-y-1.5 rounded-lg border border-line bg-canvas px-3 py-3 text-sm text-ink"
      >
        <p class="font-semibold">Configuration OAuth requise sur le serveur</p>
        <p class="text-muted">
          Ajoutez <code>EEO_GOOGLE_CLIENT_ID</code> et <code>EEO_GOOGLE_CLIENT_SECRET</code> dans le
          fichier <code>.env</code> du serveur après création d’un client OAuth Web dans Google
          Cloud Console (API Google Calendar activée).
        </p>
        <p v-if="isIntegrationAdmin" class="break-all text-xs text-muted">
          URI de redirection autorisée : <code>{{ status.redirect_uri }}</code>
        </p>
      </div>
    </div>

    <ConfirmDialog
      :open="disconnectDialogOpen"
      title="Déconnecter Google Agenda ?"
      confirm-label="Déconnecter Google Agenda"
      cancel-label="Garder la connexion"
      tone="danger"
      :pending="disconnecting"
      pending-label="Déconnexion en cours…"
      @confirm="confirmDisconnect"
      @cancel="disconnectDialogOpen = false"
    >
      <p>
        Les rendez-vous déjà enregistrés dans le cabinet restent intacts, mais les prochains
        rendez-vous ne seront plus synchronisés avec
        <strong>{{ status?.account?.email ?? 'ce compte Google' }}</strong
        >.
      </p>
    </ConfirmDialog>
  </div>
</template>
