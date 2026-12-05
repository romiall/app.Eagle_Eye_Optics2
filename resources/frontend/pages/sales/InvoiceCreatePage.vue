<script setup lang="ts">
/**
 * Nouvelle vente / facture (B02) :
 *  - Soit pour un PATIENT existant (présélectionné via `?patient=<ULID>` / `?visite=<ULID>` ou
 *    choisi par recherche ; création de fiche patient possible sans quitter le parcours).
 *  - Soit pour un CLIENT PONCTUEL (achat comptoir hors consultation : nom obligatoire, téléphone
 *    facultatif mais souhaitable ; aucune fiche créée dans `patient_records`).
 * Deux boutons radio exclusifs (« Patient » / « Client ponctuel ») permettent de choisir clairement,
 * et une recherche patient sans résultat suggère de basculer vers un client ponctuel en un clic.
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { getPatient, searchPatients } from '@/app/services/patients'
import { canOnScreen, moduleOpenOnScreen, session } from '@/app/session'
import MoneyWorkspaceLayout from '@/components/cash/MoneyWorkspaceLayout.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import ComboboxField, {
  type ComboboxOption,
  type ComboboxSearchResult,
} from '@/components/form/ComboboxField.vue'
import TextField from '@/components/form/TextField.vue'
import AppButton from '@/components/ui/AppButton.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import type { Invoice, Patient } from '@/domain/contracts/generated'
import { patientDisplayName } from '@/domain/patients/identity'
import { isUlid } from '@/domain/values/ulid'

import InvoiceEditor from './InvoiceEditor.vue'
import SaleStepsBar from './SaleStepsBar.vue'

type BuyerKind = 'patient' | 'walk_in'

const route = useRoute()
const router = useRouter()

function queryId(name: string): string | null {
  const value = route.query[name]
  return typeof value === 'string' && isUlid(value) ? value : null
}

const preselected = queryId('patient')
const visitId = preselected === null ? null : queryId('visite')

const buyerKind = ref<BuyerKind>('patient')
const patientId = ref<string | null>(preselected)
const patient = shallowRef<Patient | null>(null)
const loading = ref(false)
const problem = ref<string | null>(null)
const lastEmptyPatientQuery = ref<string | null>(null)

const walkInName = ref('')
const walkInPhone = ref('')

const canCreateDraft = computed(
  () => canOnScreen('invoice.create') || canOnScreen('exam_fee.collect'),
)
const canSearch = computed(() => canOnScreen('patient.read') && moduleOpenOnScreen('patients'))
const canCreatePatient = computed(
  () => canOnScreen('patient.create') && moduleOpenOnScreen('patients'),
)
const canListInvoices = computed(() => canOnScreen('invoice.read'))

watch(buyerKind, (next) => {
  if (next === 'walk_in') {
    patientId.value = null
    patient.value = null
    problem.value = null
    lastEmptyPatientQuery.value = null
  }
})

watch(
  patientId,
  async (id) => {
    patient.value = null
    problem.value = null
    if (id === null) return
    lastEmptyPatientQuery.value = null
    loading.value = true
    try {
      const result = await getPatient(id)
      if (result.data.id !== id) {
        problem.value =
          'Le serveur a répondu avec une autre fiche que celle demandée : rien n’est affiché.'
      } else {
        patient.value = result.data
      }
    } catch {
      problem.value =
        'La fiche du patient n’a pas pu être lue (serveur indisponible, droits ou fiche inconnue) : aucune facture ne peut être préparée sans son dossier.'
    } finally {
      loading.value = false
    }
  },
  { immediate: true },
)

const living = computed(
  () =>
    patient.value !== null &&
    !patient.value.archived &&
    patient.value.merged_into_patient_id === null,
)

const stepNumber = computed<1 | 2>(() => {
  if (buyerKind.value === 'walk_in') {
    return walkInName.value.trim().length >= 2 ? 2 : 1
  }
  return patient.value !== null && living.value ? 2 : 1
})

async function search(query: string): Promise<ComboboxSearchResult> {
  // Serveur injoignable : les fiches de CE poste répondent (jamais un « aucun patient » affirmé).
  const result = await searchPatients(query, 1, { includeLocal: true })
  const options: ComboboxOption[] = result.data.data
    .filter((summary) => !summary.archived && summary.merged_into_patient_id === null)
    .map((summary) => ({
      value: summary.id,
      label: patientDisplayName(summary.last_name, summary.first_names),
      description: `Dossier ${summary.record_number}`,
    }))
  lastEmptyPatientQuery.value = options.length === 0 ? query.trim() : null
  return result.data.meta.last_page > 1
    ? { options, notice: 'D’autres patients correspondent : précisez la recherche.' }
    : options
}

function switchToWalkInWithSuggestion(): void {
  const suggestion = lastEmptyPatientQuery.value ?? ''
  buyerKind.value = 'walk_in'
  if (suggestion.length >= 2) {
    walkInName.value = suggestion
  }
  requestAnimationFrame(() => {
    document.getElementById('facture-client-ponctuel-nom')?.focus()
  })
}

async function onCreated(invoice: Invoice): Promise<void> {
  await router.replace({ name: 'facture', params: { id: invoice.id } })
}
</script>

<template>
  <MoneyWorkspaceLayout>
    <section aria-labelledby="titre-nouvelle-facture" class="max-w-3xl space-y-6">
      <div class="space-y-1">
        <h1 id="titre-nouvelle-facture" class="text-2xl font-semibold tracking-tight">
          Nouvelle facture
        </h1>
        <p class="text-sm text-muted">
          Parcours de vente en quatre étapes : choisissez un patient ou un client ponctuel, ajoutez
          les articles, choisissez l’encaissement puis remettez le reçu.
        </p>
      </div>

      <SaleStepsBar :current="stepNumber" />

      <StateMessage v-if="!canCreateDraft" state="empty" title="Encaisser une vente déjà préparée">
        Ce compte encaisse les factures déjà créées mais ne crée pas de nouvelle facture. Ouvrez la
        liste des ventes pour encaisser un reste à encaisser.
        <template v-if="canListInvoices" #action>
          <LinkButton :to="{ name: 'factures' }" variant="primary"
            >Ouvrir les factures à encaisser</LinkButton
          >
        </template>
      </StateMessage>

      <template v-else>
        <div v-if="buyerKind === 'walk_in' || patientId === null" class="card space-y-4 p-4 sm:p-5">
          <div class="space-y-1">
            <h2 class="text-lg font-semibold">1. Qui achète ?</h2>
            <p class="text-sm text-muted">
              Choisissez un patient suivi au cabinet ou un client ponctuel qui passe uniquement
              acheter un article (aucun dossier patient n’est créé pour un client ponctuel).
            </p>
          </div>

          <fieldset v-if="preselected === null" class="space-y-2">
            <legend class="sr-only">Type d’acheteur</legend>
            <div class="grid gap-3 sm:grid-cols-2">
              <label
                class="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border p-3 transition"
                :class="
                  buyerKind === 'patient'
                    ? 'border-primary bg-primary-soft text-ink shadow-sm'
                    : 'border-line bg-canvas text-ink hover:border-gold'
                "
              >
                <input
                  v-model="buyerKind"
                  type="radio"
                  name="type-acheteur"
                  value="patient"
                  class="mt-1 size-4 accent-primary"
                />
                <span class="min-w-0">
                  <span class="block font-semibold">Patient</span>
                  <span class="block text-xs text-muted"
                    >Rattaché à un dossier patient existant ou à créer.</span
                  >
                </span>
              </label>

              <label
                class="flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border p-3 transition"
                :class="
                  buyerKind === 'walk_in'
                    ? 'border-primary bg-primary-soft text-ink shadow-sm'
                    : 'border-line bg-canvas text-ink hover:border-gold'
                "
              >
                <input
                  v-model="buyerKind"
                  type="radio"
                  name="type-acheteur"
                  value="walk_in"
                  class="mt-1 size-4 accent-primary"
                />
                <span class="min-w-0">
                  <span class="block font-semibold">Client ponctuel</span>
                  <span class="block text-xs text-muted"
                    >Achat direct (lingettes, monture, sérum…) sans dossier patient.</span
                  >
                </span>
              </label>
            </div>
          </fieldset>

          <template v-if="buyerKind === 'patient'">
            <ComboboxField
              v-if="canSearch"
              v-model="patientId"
              label="Patient"
              hint="Nom, téléphone ou numéro de dossier (2 caractères au moins) : l’identité est reprise de la fiche, jamais ressaisie."
              :search="search"
              control-id="facture-patient"
              required
              unavailable-text="Recherche serveur indisponible : cela ne prouve pas que le patient n’existe pas."
            />
            <StateMessage v-else state="forbidden" title="Choix du patient impossible">
              Ce compte ne peut pas rechercher les patients : passez en « Client ponctuel » pour une
              vente directe, ou ouvrez la facture depuis la fiche du patient ou la file du jour.
            </StateMessage>

            <div
              v-if="lastEmptyPatientQuery"
              class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gold bg-gold-soft/40 p-3 text-sm"
            >
              <p class="min-w-0 flex-1 text-ink">
                Aucun patient trouvé pour « <strong>{{ lastEmptyPatientQuery }}</strong> ». S’il
                s’agit d’un achat ponctuel sans consultation, enregistrez-le directement comme
                client ponctuel.
              </p>
              <AppButton variant="secondary" size="sm" @click="switchToWalkInWithSuggestion">
                Vendre en client ponctuel
              </AppButton>
            </div>

            <div
              v-if="canCreatePatient"
              class="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3"
            >
              <p class="text-sm text-muted">
                Cette personne vient consulter et n’a pas encore de dossier patient ?
              </p>
              <LinkButton :to="{ name: 'patient-nouveau' }" variant="secondary"
                >Créer un nouveau patient</LinkButton
              >
            </div>
          </template>

          <template v-else>
            <div class="grid gap-4 sm:grid-cols-2">
              <TextField
                v-model="walkInName"
                label="Nom du client ponctuel"
                hint="Obligatoire (au moins 2 caractères) : imprimé sur la facture et le reçu."
                control-id="facture-client-ponctuel-nom"
                :maxlength="180"
                required
              />
              <TextField
                v-model="walkInPhone"
                label="Téléphone (facultatif)"
                hint="Souhaitable pour recontacter le client si besoin, mais non obligatoire."
                control-id="facture-client-ponctuel-telephone"
                :maxlength="32"
              />
            </div>
            <p class="text-xs text-muted">
              Séparé des patients : aucune fiche médicale n’est créée dans le fichier patients. Vous
              pouvez ajouter plusieurs produits ci-dessous.
            </p>
          </template>
        </div>

        <template v-if="buyerKind === 'patient'">
          <StateMessage v-if="loading" state="loading" title="Lecture de la fiche du patient…" />
          <StateMessage v-if="problem" state="offline" title="Fiche du patient non lue">
            {{ problem }}
          </StateMessage>

          <StateMessage v-if="patient && !living" state="error" title="Fiche archivée ou fusionnée">
            Cette fiche ne reçoit plus de nouvelle facture. Ouvrez la fiche conservée.
          </StateMessage>

          <InvoiceEditor
            v-if="patient && living && patientId"
            :key="patientId"
            :patient="patient"
            :patient-id="patientId"
            :visit-id="visitId"
            @created="onCreated"
          />
        </template>

        <InvoiceEditor
          v-else
          key="client-ponctuel"
          :patient="null"
          :patient-id="null"
          :walk-in-name="walkInName"
          :walk-in-phone="walkInPhone"
          :visit-id="null"
          @created="onCreated"
        />
      </template>

      <!-- Session locale : la liste des factures demande le serveur, le retour va à la fiche du patient. -->
      <LinkButton v-if="session.status !== 'local'" :to="{ name: 'factures' }" variant="ghost"
        >Retour aux ventes</LinkButton
      >
      <LinkButton
        v-else-if="patientId"
        :to="{ name: 'patient', params: { id: patientId } }"
        variant="ghost"
        >Retour à la fiche du patient</LinkButton
      >
    </section>
  </MoneyWorkspaceLayout>
</template>
