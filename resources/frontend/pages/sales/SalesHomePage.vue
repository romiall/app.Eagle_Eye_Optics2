<script setup lang="ts">
/**
 * Ventes et caisse (B01 à B05, I00) : point d'entrée du module « sales ». Chaque écran n'est proposé
 * qu'avec son droit (le serveur revérifie chaque action) ; le stock et l'atelier n'apparaissent que
 * si leur module est ouvert.
 */
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import { canOnScreen } from '@/app/session'
import MoneyWorkspaceLayout from '@/components/cash/MoneyWorkspaceLayout.vue'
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
      title: 'Ventes',
      items: [
        {
          name: 'facture-nouvelle',
          label: 'Nouvelle vente',
          icon: 'file-plus',
          text: 'Vendre à un patient ou à un client ponctuel, ajouter les articles, encaisser tout ou partie et remettre le reçu.',
          visible:
            canOnScreen('invoice.create') ||
            canOnScreen('exam_fee.collect') ||
            canOnScreen('payment.collect'),
          primary: true,
        },
        {
          name: 'factures',
          label: 'Liste des ventes',
          icon: 'file',
          text: 'Ventes récentes, restes à encaisser, encaissement du solde, correction de paiement et remboursements.',
          visible: canOnScreen('invoice.read'),
        },
      ],
    },
    {
      id: 'caisse',
      title: 'Caisse',
      items: [
        {
          name: 'caisse',
          label: 'Caisse (Entrées / Sorties)',
          icon: 'cash',
          text: 'Ouvrir et fermer la caisse, enregistrer approvisionnements, dépenses et dépôts fin de journée.',
          visible: canOnScreen('cash.own_session') || canOnScreen('cash.manage'),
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
      ],
    },
  ]
    .map((group) => ({ ...group, items: group.items.filter((entry) => entry.visible) }))
    .filter((group) => group.items.length > 0),
)
</script>

<template>
  <MoneyWorkspaceLayout>
    <section aria-labelledby="titre-ventes" class="page-stack max-w-4xl">
      <PageHeader
        title-id="titre-ventes"
        title="Ventes"
        icon="sales"
        subtitle="Créez une vente, suivez les ventes récentes et accédez directement à la caisse."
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
                    entry.primary
                      ? 'bg-primary text-primary-contrast'
                      : 'bg-gold-soft text-gold-ink',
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
  </MoneyWorkspaceLayout>
</template>
