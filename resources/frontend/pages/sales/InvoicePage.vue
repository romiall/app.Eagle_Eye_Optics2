<script setup lang="ts">
/**
 * Facture (B02 à B04) : un brouillon s'édite et s'émet (`InvoiceEditor`), une facture émise se lit et
 * s'encaisse (`InvoiceDetails`). La facture est relue sur le serveur ; sans réponse, elle est
 * « indisponible », jamais une ancienne copie présentée comme actuelle. L'identifiant de l'adresse est
 * un ULID opaque : aucune donnée personnelle dans l'URL. L'éditeur est recréé pour chaque facture (clé),
 * et une facture émise ailleurs pendant l'édition est relue puis affichée émise.
 */
import { computed, shallowRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'

import { clinicTimeZone } from '@/app/clinicTime'
import { getInvoice } from '@/app/services/billing'
import { getPatient } from '@/app/services/patients'
import { canOnScreen, session } from '@/app/session'
import MoneyWorkspaceLayout from '@/components/cash/MoneyWorkspaceLayout.vue'
import FreshnessNote from '@/components/feedback/FreshnessNote.vue'
import StateMessage from '@/components/feedback/StateMessage.vue'
import PageHeader from '@/components/layout/PageHeader.vue'
import StatusChip, { type ChipTone } from '@/components/layout/StatusChip.vue'
import LinkButton from '@/components/ui/LinkButton.vue'
import type { Invoice, Patient } from '@/domain/contracts/generated'
import { useServerRead } from '@/pages/today/useServerRead'

import { takeSalesFlash } from './flash'
import { invoiceStatusLabel, invoiceStatusSymbol, invoiceTitle } from './format'
import InvoiceDetails from './InvoiceDetails.vue'
import InvoiceEditor from './InvoiceEditor.vue'
import SalesReadMessage from './SalesReadMessage.vue'

const route = useRoute()
const id = computed(() => String(route.params['id']))
const flash = shallowRef<string | null>(takeSalesFlash())
const timeZone = clinicTimeZone()

const read = useServerRead<Invoice>(() => getInvoice(id.value))
watch(id, () => void read.reload())

/** Facture lue pour CET identifiant : une lecture précédente ne s'affiche jamais à sa place. */
const invoice = computed(() => (read.data.value?.id === id.value ? read.data.value : null))

/** Identité du patient d'un brouillon (fiche actuelle) ; une facture émise montre son snapshot figé. */
const patient = shallowRef<Patient | null>(null)
watch(
  () => invoice.value?.patient_id ?? null,
  async (patientId) => {
    patient.value = null
    if (patientId === null || !canOnScreen('patient.read')) return
    try {
      const result = await getPatient(patientId)
      if (result.data.id === patientId) patient.value = result.data
    } catch {
      patient.value = null
    }
  },
  { immediate: true },
)

/** Vrai tant que la facture affichée est la copie de CE poste (le serveur ne la connaît pas encore). */
const onDevice = shallowRef(false)
watch(
  () => read.freshness.value,
  (freshness) => {
    onDevice.value = freshness !== null && freshness.serverAsOf === null
  },
)

function onIssued(issued: Invoice, issuedOnDevice: boolean): void {
  flash.value = takeSalesFlash()
  read.data.value = issued
  onDevice.value = issuedOnDevice
}

function onAbandoned(abandoned: Invoice): void {
  flash.value = takeSalesFlash()
  read.data.value = abandoned
}

function onRecorded(update: { balance: Invoice['balance']; ledgerVersion: number }): void {
  if (read.data.value !== null && update.ledgerVersion > (read.data.value.ledger_version ?? 0)) {
    read.data.value = {
      ...read.data.value,
      balance: update.balance,
      ledger_version: update.ledgerVersion,
    }
  }
}

function reload(): void {
  void read.reload()
}

function statusTone(status: Invoice['status']): ChipTone {
  if (status === 'ISSUED') return 'success'
  if (status === 'ABANDONED') return 'warning'
  return 'neutral'
}

const backLink = computed(() => {
  if (session.status !== 'local') {
    return { to: { name: 'factures' }, label: 'Retour aux ventes' }
  }
  return invoice.value && invoice.value.patient_id !== null
    ? {
        to: { name: 'patient', params: { id: invoice.value.patient_id } },
        label: 'Retour à la fiche du patient',
      }
    : undefined
})
</script>

<template>
  <MoneyWorkspaceLayout>
    <section aria-labelledby="titre-facture" class="page-stack max-w-3xl">
      <StateMessage v-if="flash" state="success" :title="flash" />

      <template v-if="invoice">
        <PageHeader
          title-id="titre-facture"
          :title="invoiceTitle(invoice.number)"
          icon="file"
          :back="backLink"
        >
          <div class="flex flex-wrap items-center gap-3">
            <StatusChip :tone="statusTone(invoice.status)">
              <span aria-hidden="true">{{ invoiceStatusSymbol(invoice.status) }}</span>
              {{ invoiceStatusLabel(invoice.status) }}
            </StatusChip>
            <!-- Provenance (L1D07) : le devis dont cette facture est née reste consultable. -->
            <RouterLink
              v-if="invoice.quote_id"
              :to="{ name: 'devis-detail', params: { id: invoice.quote_id } }"
              class="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-4"
              >Établie depuis un devis : ouvrir le devis d’origine</RouterLink
            >
          </div>
        </PageHeader>

        <SalesReadMessage
          v-if="read.state.value !== 'ready' && read.state.value !== 'loading'"
          :state="read.state.value"
          subject="la facture"
          :error="read.error.value"
          not-found-title="Facture introuvable"
          @retry="reload"
        />

        <InvoiceEditor
          v-if="invoice.status === 'DRAFT'"
          :key="`brouillon-${invoice.id}`"
          :patient="patient"
          :patient-id="invoice.patient_id"
          :walk-in-name="invoice.walk_in_customer_name ?? null"
          :walk-in-phone="invoice.walk_in_customer_phone ?? null"
          :visit-id="invoice.visit_id"
          :initial="invoice"
          :local="onDevice"
          @issued="onIssued"
          @abandoned="onAbandoned"
          @stale="reload"
        />
        <InvoiceDetails
          v-else-if="invoice.status === 'ISSUED'"
          :invoice="invoice"
          :local="onDevice"
          @recorded="onRecorded"
          @reload="reload"
        />
        <StateMessage v-else state="empty" title="Facture abandonnée">
          Ce brouillon a été abandonné : il n’a ni numéro ni effet financier.
        </StateMessage>

        <FreshnessNote
          v-if="read.freshness.value"
          :freshness="read.freshness.value"
          :time-zone="timeZone"
        />
      </template>

      <template v-else>
        <h1 id="titre-facture" class="text-2xl font-semibold tracking-tight">Facture</h1>
        <StateMessage v-if="read.state.value === 'ready'" state="error" title="Facture inattendue">
          Le serveur a répondu avec une autre facture que celle demandée : rien n’est affiché.
        </StateMessage>
        <SalesReadMessage
          :state="read.state.value"
          subject="la facture"
          :error="read.error.value"
          not-found-title="Facture introuvable"
          @retry="reload"
        />
      </template>

      <!-- Session locale : la liste des factures demande le serveur, le retour va à la fiche du patient. -->
      <LinkButton v-if="session.status !== 'local'" :to="{ name: 'factures' }" variant="ghost"
        >Retour aux ventes</LinkButton
      >
      <LinkButton
        v-else-if="invoice && invoice.patient_id !== null"
        :to="{ name: 'patient', params: { id: invoice.patient_id } }"
        variant="ghost"
        >Retour à la fiche du patient</LinkButton
      >
    </section>
  </MoneyWorkspaceLayout>
</template>
