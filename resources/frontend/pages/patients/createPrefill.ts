import { knownAccountId } from '@/app/session'

/**
 * Pré-remplissage éphémère entre une recherche infructueuse (Patients, Arrivée, Nouveau RDV) et
 * l'écran « Nouveau patient », plus l'intention de suite (arrivée ou rendez-vous). Conservé en
 * mémoire applicative seulement, rattaché au compte actif : jamais dans l'URL ni localStorage.
 */
export type PostCreateIntent = 'arrival' | 'appointment' | null

export interface CreatePatientPrefill {
  query: string
  intent: PostCreateIntent
}

let pending: { owner: string | null; value: CreatePatientPrefill } | null = null

export function setCreatePatientPrefill(query: string, intent: PostCreateIntent = null): void {
  const trimmed = query.trim()
  if (trimmed === '' && intent === null) {
    pending = null
    return
  }
  pending = {
    owner: knownAccountId(),
    value: { query: trimmed, intent },
  }
}

export function takeCreatePatientPrefill(): CreatePatientPrefill | null {
  if (pending === null) return null
  const current = pending
  pending = null
  if (current.owner !== knownAccountId()) return null
  return current.value
}

/** Réservé aux tests. */
export function resetCreatePatientPrefillForTests(): void {
  pending = null
}
