import { vi } from 'vitest'
import type { Workbox } from 'workbox-window'

import { RELOAD_REFUSED_MS, type UpdateEnvironment } from '@/app/services/appUpdate'

/**
 * Doubles de test de la mise à jour de l'application (O06) : un `Workbox` factice dont les événements se déclenchent à
 * la main, et un environnement (horloge, visibilité, réseau, saisies en cours, minuteurs, rechargement) entièrement
 * commandé. Le vrai service worker est éprouvé par tests/e2e/app-update.spec.ts.
 */
export class FakeWorkbox {
  update = vi.fn(async () => undefined)
  messageSkipWaiting = vi.fn()
  private readonly listeners = new Map<string, Set<() => void>>()

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }

  emit(type: 'installing' | 'waiting' | 'redundant' | 'controlling'): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  asWorkbox(): Workbox {
    return this as unknown as Workbox
  }
}

interface PendingTimer {
  milliseconds: number
  task: () => void
}

export interface FakeEnvironment extends UpdateEnvironment {
  clock: { now: number }
  page: { visible: boolean; online: boolean; unsavedChanges: boolean }
  reload: ReturnType<typeof vi.fn<() => void>>
  /** Modifie l'état « saisie non enregistrée » et notifie lorsqu'elle redevient enregistrée. */
  setUnsavedChanges(dirty: boolean): void
  /** Rappelle les écouteurs de retour sur l'application. */
  fireReturn(trigger?: 'return' | 'online'): void
  /** Déclenche le minuteur périodique. */
  firePeriodic(): void
  /** Déclenche le délai de stabilisation après fin de saisie (installation/rechargement automatique). */
  fireAutoApply(): void
  /** Déclenche le délai « installation non aboutie » ou « rechargement refusé ». */
  fireStall(): void
  removedReturn: number
  stoppedPeriodic: number
  removedUnsaved: number
}

export function fakeEnvironment(): FakeEnvironment {
  let returnListener: ((trigger: 'return' | 'online') => void) | null = null
  let unsavedClearedListener: (() => void) | null = null
  let periodic: (() => void) | null = null
  const timers = new Set<PendingTimer>()
  const environment: FakeEnvironment = {
    clock: { now: 1_000_000 },
    page: { visible: true, online: true, unsavedChanges: false },
    reload: vi.fn<() => void>(),
    removedReturn: 0,
    stoppedPeriodic: 0,
    removedUnsaved: 0,
    now: () => environment.clock.now,
    visible: () => environment.page.visible,
    online: () => environment.page.online,
    hasUnsavedChanges: () => environment.page.unsavedChanges,
    onUnsavedChangesCleared(listener) {
      unsavedClearedListener = listener
      return () => {
        environment.removedUnsaved += 1
        unsavedClearedListener = null
      }
    },
    setUnsavedChanges(dirty) {
      const wasDirty = environment.page.unsavedChanges
      environment.page.unsavedChanges = dirty
      if (wasDirty && !dirty) unsavedClearedListener?.()
    },
    onReturn(listener) {
      returnListener = listener
      return () => {
        environment.removedReturn += 1
        returnListener = null
      }
    },
    every(_milliseconds, task) {
      periodic = task
      return () => {
        environment.stoppedPeriodic += 1
        periodic = null
      }
    },
    later(milliseconds, task) {
      const entry: PendingTimer = { milliseconds, task }
      timers.add(entry)
      return () => {
        timers.delete(entry)
      }
    },
    fireReturn(trigger = 'return') {
      returnListener?.(trigger)
    },
    firePeriodic() {
      periodic?.()
    },
    fireAutoApply() {
      for (const entry of [...timers]) {
        if (entry.milliseconds < RELOAD_REFUSED_MS) {
          timers.delete(entry)
          entry.task()
        }
      }
    },
    fireStall() {
      for (const entry of [...timers]) {
        if (entry.milliseconds >= RELOAD_REFUSED_MS) {
          timers.delete(entry)
          entry.task()
        }
      }
    },
  }
  return environment
}
