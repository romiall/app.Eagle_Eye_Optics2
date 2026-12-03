<script setup lang="ts">
/**
 * Ventes et caisse (B01 à B05, I00) : point d'entrée du module « sales ». Chaque écran n'est proposé
 * qu'avec son droit (le serveur revérifie chaque action) ; le stock et l'atelier n'apparaissent que
 * si leur module est ouvert.
 */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { canOnScreen, moduleOpenOnScreen } from '@/app/session'
import PageHeader from '@/components/layout/PageHeader.vue'
import AppIcon from '@/components/ui/AppIcon.vue'

interface Entry {
  name: string
  label: string
  text: string
  icon: string
  visible: boolean
  primary?: boolean
}

interface EntryGroup {
  id: string
  title: string
  items: Entry[]
}

const groups = computed<EntryGroup[]>(() =>
  [
    {
      id: 'vendre',
      title: 'Vendre',
      items: [
        {
          name: 'facture-nouvelle',
          label: 'Nouvelle vente',
          icon: 'file-plus',
          text: 'Choisir le patient, ajouter les articles, encaisser tout ou partie et remettre le reçu.',
          visible:
            canOnScreen('invoice.create') ||
            canOnScreen('exam_fee.collect') ||
            canOnScreen('payment.collect'),
          primary: true,
        },
        {
          name: 'devis',
          label: 'Devis',
          icon: 'clipboard',
          text: 'Propositions remises au client, révisions réimprimables et conversion en facture.',
          visible: canOnScreen('invoice.read'),
        },
      ],
    },
    {
      id: 'encaisser-un-reste',
      title: 'Encaisser un reste',
      items: [
        {
          name: 'factures',
          label: 'Factures',
          icon: 'file',
          text: 'Brouillons et factures émises : voir le reste à encaisser, encaisser un acompte ou le solde et réimprimer les reçus.',
          visible: canOnScreen('invoice.read'),
        },
        {
          name: 'rapprochement',
          label: 'Rapprochements par canal',
          icon: 'check-circle',
          text: 'Pointer Mobile Money, banque, chèque et espèces avec le relevé, joindre le justificatif et valider.',
          visible: canOnScreen('finance.reconcile'),
        },
      ],
    },
    {
      id: 'caisse',
      title: 'Caisse',
      items: [
        {
          name: 'caisse',
          label: 'Caisse',
          icon: 'cash',
          text: 'Ouvrir et clôturer la session du tiroir espèces, lire entrées et sorties, et enregistrer les opérations hors vente.',
          visible: canOnScreen('cash.own_session'),
        },
        {
          name: 'caisse-du-jour',
          label: 'Caisse du jour',
          icon: 'receipt',
          text: canOnScreen('finance.global.read')
            ? 'Entrées par mode, sorties, espèces attendues dans le tiroir, ventes émises et reste à encaisser.'
            : 'Vos entrées par mode, vos sorties et vos sessions du jour.',
          visible: canOnScreen('finance.global.read') || canOnScreen('cash.own_session'),
        },
        {
          name: 'depenses',
          label: 'Dépenses',
          icon: 'wallet',
          text: 'Enregistrer une dépense (tiroir espèces ou autre canal), sans ouverture de caisse exigée hors espèces.',
          visible: canOnScreen('cash.own_session') || canOnScreen('cash.manage'),
        },
        {
          name: 'finance',
          label: 'Finance du cabinet',
          icon: 'chart',
          text: 'Chiffre d’affaires, encaissements, créances et caisse sur une période, avec la fraîcheur des postes (gérante).',
          visible: canOnScreen('finance.global.read'),
        },
        {
          name: 'rapports-gestion',
          label: 'Rapports de gestion',
          icon: 'reports',
          text: 'Tableaux consolidés multi-domaines (Finance, Stock, Atelier, Patients, Clinique), comparaison N vs N-1 et téléchargements CSV / JSON.',
          visible:
            moduleOpenOnScreen('reports') &&
            (canOnScreen('statistics.activity') ||
              canOnScreen('statistics.clinical') ||
              canOnScreen('finance.global.read') ||
              canOnScreen('stock.read') ||
              canOnScreen('workshop.manage')),
        },
      ],
    },
    {
      id: 'catalogue-stock',
      title: 'Catalogue et stock',
      items: [
        {
          name: 'catalogue',
          label: 'Catalogue',
          icon: 'tag',
          text: 'Articles, prestations et prix de vente (gérante).',
          visible: canOnScreen('catalog.manage'),
        },
        {
          name: 'taxes',
          label: 'Règles fiscales',
          icon: 'percent',
          text: 'Taux saisis et validés par la gérante ; aucune taxe n’est préconfigurée.',
          visible: canOnScreen('catalog.manage'),
        },
        {
          name: 'stock',
          label: 'Stock',
          icon: 'stock',
          text: 'Disponibilités et stock initial (gérante).',
          visible: moduleOpenOnScreen('stock') && canOnScreen('stock.read'),
        },
        {
          name: 'workshop',
          label: 'Atelier optique',
          icon: 'workshop',
          text: 'Suivi des montages de lunettes confiés au laboratoire optique après facturation.',
          visible: moduleOpenOnScreen('workshop') && canOnScreen('workshop.manage'),
        },
      ],
    },
  ]
    .map((group) => ({ ...group, items: group.items.filter((entry) => entry.visible) }))
    .filter((group) => group.items.length > 0),
)
</script>

<template>
  <section aria-labelledby="titre-ventes" class="page-stack max-w-4xl">
    <PageHeader
      title-id="titre-ventes"
      title="Ventes et caisse"
      icon="sales"
      subtitle="Commencez par « Nouvelle vente » pour facturer et encaisser, puis retrouvez les restes à encaisser, la caisse et le catalogue."
    />

    <div v-for="group in groups" :key="group.id" class="space-y-3">
      <h2 class="section-title">{{ group.title }}</h2>
      <ul class="grid gap-3 sm:grid-cols-2">
        <li v-for="entry in group.items" :key="entry.name" class="min-w-0">
          <RouterLink
            :to="{ name: entry.name }"
            :class="[
              'card card-link h-full p-4',
              entry.primary ? 'border-gold bg-primary-soft' : '',
            ]"
          >
            <span class="flex items-start gap-3">
              <span
                aria-hidden="true"
                :class="[
                  'flex size-10 shrink-0 items-center justify-center rounded-xl',
                  entry.primary ? 'bg-primary text-primary-contrast' : 'bg-gold-soft text-gold-ink',
                ]"
              >
                <AppIcon :name="entry.icon" :size="20" />
              </span>
              <span class="min-w-0 flex-1 space-y-1">
                <span class="flex items-center justify-between gap-2 font-semibold text-ink">
                  <span>{{ entry.label }}</span>
                  <AppIcon name="chevron-right" :size="18" class="text-muted" />
                </span>
                <span class="block text-sm text-muted">{{ entry.text }}</span>
              </span>
            </span>
          </RouterLink>
        </li>
      </ul>
    </div>

    <p v-if="groups.length === 0" class="text-base">
      Aucun écran de vente n’est ouvert à ce compte.
    </p>
  </section>
</template>
