<script setup lang="ts">
/**
 * Guide visuel illustré pas à pas intégré dans `/aide` : conçu pour une prise en main immédiate
 * (langage simple, captures d’écran réelles avec zoom, parcours du jour en 4 étapes, accès directs
 * vers chaque écran autorisé, fiche mémo « Ma journée type » et réponses rapides aux soucis).
 */
import { computed, nextTick, ref, useId } from 'vue'

import AppButton from '@/components/ui/AppButton.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LinkButton from '@/components/ui/LinkButton.vue'

import {
  DAY_ROUTINE_ROWS,
  TRAINING_VIDEO,
  TROUBLESHOOTING_QA,
  VISUAL_TUTORIAL_SECTIONS,
  WORKFLOW_OVERVIEW,
  type TutorialScreenshot,
} from './visualTutorialContent'

const props = defineProps<{
  canOpenScreen: (routeName: string) => boolean
}>()

const emit = defineEmits<{
  openReference: []
}>()

const uid = useId()
const activeChapter = ref<string>('all')
const zoomed = ref<TutorialScreenshot | null>(null)
const lightbox = ref<HTMLDialogElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
const activeVideoChapter = ref<number>(0)

function jumpToVideoChapter(seconds: number): void {
  activeVideoChapter.value = seconds
  const el = videoEl.value
  if (el === null) return
  try {
    el.currentTime = seconds
    const result = el.play()
    if (result && typeof result.catch === 'function') {
      void result.catch(() => undefined)
    }
  } catch {
    // Lecture ignorée si bloquée par le navigateur : la position reste calée sur le chapitre choisi.
  }
}

const displayedSections = computed(() =>
  activeChapter.value === 'all'
    ? VISUAL_TUTORIAL_SECTIONS
    : VISUAL_TUTORIAL_SECTIONS.filter((section) => section.id === activeChapter.value),
)

const showMemoAndFaq = computed(
  () => activeChapter.value === 'all' || activeChapter.value === 'memo',
)

async function openZoom(shot: TutorialScreenshot): Promise<void> {
  zoomed.value = shot
  await nextTick()
  const el = lightbox.value
  if (el !== null && !el.open) {
    try {
      if (typeof el.showModal === 'function') el.showModal()
      else el.setAttribute('open', '')
    } catch {
      el.setAttribute('open', '')
    }
  }
}

function closeZoom(): void {
  const el = lightbox.value
  if (el !== null && el.open) {
    if (typeof el.close === 'function') el.close()
    else el.removeAttribute('open')
  }
  zoomed.value = null
}
</script>

<template>
  <div class="@container min-w-0 space-y-8">
    <header class="space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm font-semibold tracking-wide text-gold-ink uppercase">
          Tutoriel d’utilisation illustré
        </p>
        <AppButton variant="ghost" size="sm" class="print:hidden" @click="emit('openReference')">
          <AppIcon name="list" :size="16" />Index complet et référence des écrans
        </AppButton>
      </div>
      <h2
        tabindex="-1"
        class="scroll-mt-6 text-2xl font-semibold tracking-tight break-words focus:outline-none"
      >
        Guide pratique pas à pas (avec captures d’écran)
      </h2>
      <p class="max-w-prose text-base text-muted">
        Regardez la vidéo de formation directement ci-dessous, ou suivez le guide illustré étape par
        étape : caisse, ventes (patients et clients ponctuels), dossiers patients, rendez-vous,
        consultations, stock, inventaire et statistiques. Cliquez sur une capture d’écran pour
        l’agrandir.
      </p>
    </header>

    <!-- Lecteur vidéo HD intégré en tête de la première page de la documentation -->
    <section
      :aria-labelledby="`${uid}-video`"
      class="card min-w-0 space-y-4 border-gold/60 p-4 sm:p-6 print:hidden"
    >
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 space-y-1">
          <p class="text-xs font-semibold tracking-wide text-gold-ink uppercase">
            Formation vidéo intégrée · {{ TRAINING_VIDEO.durationLabel }} · Full HD 1080p
          </p>
          <h3 :id="`${uid}-video`" class="text-lg font-semibold break-words text-ink sm:text-xl">
            {{ TRAINING_VIDEO.title }}
          </h3>
          <p class="max-w-prose text-sm text-muted">
            {{ TRAINING_VIDEO.subtitle }}
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          <a
            href="/formation"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-gold bg-gold-soft/70 px-3 py-1.5 text-sm font-medium text-ink transition-colors hover:bg-gold-soft"
          >
            <AppIcon name="arrow-right" :size="16" />Page publique (partage WhatsApp)
          </a>
          <a
            :href="TRAINING_VIDEO.src"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-medium text-ink transition-colors hover:bg-primary-soft"
          >
            <AppIcon name="arrow-right" :size="16" />Ouvrir la vidéo seule
          </a>
        </div>
      </div>

      <div class="overflow-hidden rounded-xl border border-line bg-ink shadow-card">
        <video
          ref="videoEl"
          controls
          playsinline
          preload="metadata"
          :poster="TRAINING_VIDEO.poster"
          class="aspect-video w-full max-w-full bg-ink"
          aria-label="Vidéo de formation complète Eagle’s Eye Optics Medical"
        >
          <source :src="TRAINING_VIDEO.src" type="video/mp4" />
          Votre navigateur ne prend pas en charge la lecture vidéo intégrée.
          <a :href="TRAINING_VIDEO.src">Ouvrir la vidéo de formation (MP4)</a>.
        </video>
      </div>

      <div class="space-y-2">
        <p class="text-xs font-semibold tracking-wide text-muted uppercase">
          Aller directement à un chapitre de la vidéo
        </p>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="chapter in TRAINING_VIDEO.chapters"
            :key="chapter.seconds"
            type="button"
            :aria-pressed="activeVideoChapter === chapter.seconds ? 'true' : 'false'"
            :class="[
              'inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-left text-xs font-medium transition-colors sm:text-sm',
              activeVideoChapter === chapter.seconds
                ? 'border-gold bg-gold-soft text-ink'
                : 'border-line bg-canvas text-ink hover:bg-primary-soft',
            ]"
            @click="jumpToVideoChapter(chapter.seconds)"
          >
            <span class="font-mono text-xs text-gold-ink">{{ chapter.timeLabel }}</span>
            <span>{{ chapter.title }}</span>
          </button>
        </div>
      </div>
    </section>

    <!-- Vue d'ensemble très simple du flux de la journée -->
    <section
      :aria-labelledby="`${uid}-workflow`"
      class="rounded-xl border border-gold/50 bg-gold-soft/35 p-4 sm:p-5"
    >
      <h3 :id="`${uid}-workflow`" class="text-base font-semibold text-ink">
        Votre journée au cabinet en 4 étapes simples
      </h3>
      <ol class="mt-3 grid gap-3 sm:grid-cols-2 @3xl:grid-cols-4">
        <li
          v-for="item in WORKFLOW_OVERVIEW"
          :key="item.step"
          class="min-w-0 rounded-xl border border-line bg-surface p-3.5 shadow-card"
        >
          <p class="text-xs font-semibold tracking-wide text-gold-ink uppercase">{{ item.step }}</p>
          <p class="mt-1 text-base font-semibold text-ink">{{ item.title }}</p>
          <p class="mt-1 text-sm text-muted">{{ item.detail }}</p>
        </li>
      </ol>
    </section>

    <!-- Filtre rapide par chapitre -->
    <nav aria-label="Choisir un chapitre du guide visuel" class="flex flex-wrap gap-2 print:hidden">
      <button
        type="button"
        :aria-pressed="activeChapter === 'all' ? 'true' : 'false'"
        :class="[
          'inline-flex min-h-11 items-center rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
          activeChapter === 'all'
            ? 'border-primary bg-primary text-primary-contrast'
            : 'border-line bg-surface text-ink hover:bg-primary-soft',
        ]"
        @click="activeChapter = 'all'"
      >
        Tout afficher (1 à 10)
      </button>
      <button
        v-for="section in VISUAL_TUTORIAL_SECTIONS"
        :key="section.id"
        type="button"
        :aria-pressed="activeChapter === section.id ? 'true' : 'false'"
        :class="[
          'inline-flex min-h-11 items-center rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
          activeChapter === section.id
            ? 'border-primary bg-primary text-primary-contrast'
            : 'border-line bg-surface text-ink hover:bg-primary-soft',
        ]"
        @click="activeChapter = section.id"
      >
        {{ section.number }}. {{ section.shortLabel }}
      </button>
      <button
        type="button"
        :aria-pressed="activeChapter === 'memo' ? 'true' : 'false'"
        :class="[
          'inline-flex min-h-11 items-center rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors',
          activeChapter === 'memo'
            ? 'border-primary bg-primary text-primary-contrast'
            : 'border-line bg-surface text-ink hover:bg-primary-soft',
        ]"
        @click="activeChapter = 'memo'"
      >
        9–10. Mémo &amp; Soucis
      </button>
    </nav>

    <!-- Chapitres illustrés 1 à 8 -->
    <div class="space-y-8">
      <article
        v-for="section in displayedSections"
        :id="`guide-${section.id}`"
        :key="section.id"
        :aria-labelledby="`${uid}-sec-${section.id}`"
        class="card min-w-0 space-y-5 p-4 sm:p-6"
      >
        <header class="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
          <div class="min-w-0 space-y-1">
            <p class="text-xs font-semibold tracking-wide text-gold-ink uppercase">
              Étape {{ section.number }} · {{ section.audience }}
            </p>
            <h3 :id="`${uid}-sec-${section.id}`" class="text-xl font-semibold break-words text-ink">
              {{ section.number }}. {{ section.title }}
            </h3>
            <p class="max-w-prose text-sm text-muted">{{ section.summary }}</p>
          </div>
          <LinkButton
            v-if="section.practiceRoute && props.canOpenScreen(section.practiceRoute)"
            :to="{ name: section.practiceRoute }"
            variant="secondary"
            size="sm"
            class="shrink-0 print:hidden"
          >
            <AppIcon name="arrow-right" :size="16" />{{ section.practiceLabel ?? 'Ouvrir l’écran' }}
          </LinkButton>
        </header>

        <div
          v-if="section.goldenRule"
          role="note"
          class="rounded-xl border border-gold bg-gold-soft/50 p-3.5 text-sm text-ink"
        >
          <p class="font-semibold text-gold-ink">À retenir absolument</p>
          <p class="mt-1">{{ section.goldenRule }}</p>
        </div>

        <div class="space-y-6">
          <section
            v-for="step in section.steps"
            :key="step.title"
            class="min-w-0 space-y-3 rounded-xl border border-line bg-canvas p-4"
          >
            <h4 class="text-base font-semibold text-ink">{{ step.title }}</h4>
            <p v-if="step.intro" class="text-sm text-muted">{{ step.intro }}</p>
            <ol class="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-ink sm:text-base">
              <li v-for="(line, idx) in step.actions" :key="idx" class="break-words">{{ line }}</li>
            </ol>
            <p
              v-if="step.note"
              class="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted"
            >
              <strong class="text-ink">Bon à savoir :</strong> {{ step.note }}
            </p>

            <div
              v-if="step.screenshots && step.screenshots.length > 0"
              :class="[
                'grid gap-4 pt-1',
                step.screenshots.length > 1 ? '@2xl:grid-cols-2' : 'grid-cols-1',
              ]"
            >
              <figure
                v-for="shot in step.screenshots"
                :key="shot.src"
                class="min-w-0 overflow-hidden rounded-xl border border-line bg-surface shadow-card"
              >
                <button
                  type="button"
                  class="group relative block w-full cursor-zoom-in text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  :aria-label="`Agrandir la capture : ${shot.caption}`"
                  @click="openZoom(shot)"
                >
                  <img
                    :src="shot.src"
                    :alt="shot.alt"
                    loading="lazy"
                    class="h-auto w-full max-w-full border-b border-line object-contain transition-opacity group-hover:opacity-95"
                  />
                  <span
                    class="absolute right-2 bottom-4 rounded-md bg-ink/80 px-2 py-1 text-xs font-medium text-surface opacity-90 print:hidden"
                  >
                    Cliquer pour agrandir
                  </span>
                </button>
                <figcaption class="px-3 py-2 text-xs text-muted sm:text-sm">
                  {{ shot.caption }}
                </figcaption>
              </figure>
            </div>
          </section>
        </div>
      </article>

      <!-- Section 9 : Fiche mémo Ma journée type -->
      <article
        v-if="showMemoAndFaq"
        id="guide-journee-type"
        :aria-labelledby="`${uid}-journee`"
        class="card min-w-0 space-y-4 p-4 sm:p-6"
      >
        <header class="space-y-1 border-b border-line pb-3">
          <p class="text-xs font-semibold tracking-wide text-gold-ink uppercase">
            Étape 9 · Aide-mémoire à imprimer
          </p>
          <h3 :id="`${uid}-journee`" class="text-xl font-semibold text-ink">
            9. Fiche mémo : « Ma journée type »
          </h3>
        </header>
        <ul role="list" class="space-y-2.5 sm:hidden">
          <li
            v-for="row in DAY_ROUTINE_ROWS"
            :key="row.moment"
            class="rounded-xl border border-line bg-canvas p-3 text-sm"
          >
            <p class="font-semibold text-ink">{{ row.moment }}</p>
            <p class="mt-1 text-ink">{{ row.action }}</p>
            <p class="mt-1 text-xs text-muted">{{ row.where }}</p>
          </li>
        </ul>
        <div class="hidden overflow-x-auto sm:block">
          <table class="w-full border-collapse text-left text-sm">
            <thead>
              <tr class="border-b border-line bg-canvas text-ink">
                <th class="px-3 py-2 font-semibold">Moment</th>
                <th class="px-3 py-2 font-semibold">Ce que je fais</th>
                <th class="px-3 py-2 font-semibold">Où cliquer</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-line">
              <tr v-for="row in DAY_ROUTINE_ROWS" :key="row.moment">
                <td class="px-3 py-2.5 font-medium text-ink">{{ row.moment }}</td>
                <td class="px-3 py-2.5 text-ink">{{ row.action }}</td>
                <td class="px-3 py-2.5 text-muted">{{ row.where }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>

      <!-- Section 10 : En cas de souci -->
      <article
        v-if="showMemoAndFaq"
        id="guide-soucis"
        :aria-labelledby="`${uid}-soucis`"
        class="card min-w-0 space-y-4 p-4 sm:p-6"
      >
        <header class="space-y-1 border-b border-line pb-3">
          <p class="text-xs font-semibold tracking-wide text-gold-ink uppercase">
            Étape 10 · Dépannage rapide
          </p>
          <h3 :id="`${uid}-soucis`" class="text-xl font-semibold text-ink">
            10. En cas de souci : que faire ?
          </h3>
        </header>
        <div class="space-y-2.5">
          <details
            v-for="item in TROUBLESHOOTING_QA"
            :key="item.question"
            open
            class="rounded-xl border border-line bg-canvas p-3.5"
          >
            <summary class="cursor-pointer font-semibold text-ink">
              {{ item.question }}
            </summary>
            <p class="mt-2 text-sm leading-relaxed text-muted">{{ item.answer }}</p>
          </details>
        </div>
      </article>
    </div>

    <!-- Lightbox de zoom sur les captures d'écran -->
    <dialog
      ref="lightbox"
      aria-label="Capture d’écran agrandie"
      class="m-auto max-h-[92dvh] w-[min(96vw,76rem)] overflow-auto rounded-2xl border border-line bg-surface p-4 text-ink shadow-raised backdrop:bg-ink/70"
      @cancel.prevent="closeZoom"
      @click.self="closeZoom"
    >
      <div v-if="zoomed" class="space-y-3">
        <div class="flex items-start justify-between gap-3">
          <p class="text-sm font-medium text-ink">{{ zoomed.caption }}</p>
          <AppButton variant="secondary" size="sm" @click="closeZoom">
            <AppIcon name="x" :size="16" />Fermer
          </AppButton>
        </div>
        <img
          :src="zoomed.src"
          :alt="zoomed.alt"
          class="h-auto w-full rounded-lg border border-line"
        />
      </div>
    </dialog>
  </div>
</template>
