import {
  catalogFormFromItem,
  type CatalogRequestPayload,
  validateCatalogForm,
} from '../billing/catalog'
import type { CatalogItem, StockAvailability } from '../contracts/generated'
import { RuleViolation } from '../errors'
import { FixedDecimal, Quantity } from '../values/decimal'
import { trimBlanks } from '../values/text'
import { quantityLabel, REASON_MAX_LENGTH, REASON_MIN_LENGTH } from './delivery'
import { centralAvailable } from './stock'

/**
 * Règles pures pour la gestion simplifiée du stock :
 * - Approvisionnement rapide (quantité entrée en stock, référence auto-générée) ;
 * - Mise à jour directe à une quantité cible (calcul exact sans flottant de l'écart signé,
 *   orientation automatique vers le stock initial si l'article n'a encore aucune position ou vers
 *   un mouvement d'ajustement signé sinon) ;
 * - Suggestions de motifs rapides pour éviter la friction répétitive tout en gardant un journal d'audit complet.
 */

export const QUICK_ADJUSTMENT_REASONS = [
  'Mise à jour manuelle du stock',
  'Comptage physique',
  'Erreur de saisie',
  'Casse ou article abîmé',
] as const

export const QUICK_BREAKAGE_REASONS = [
  'Casse ou article abîmé',
  'Perte constatée',
  'Article périmé retiré',
] as const

export const QUICK_INVENTORY_VARIANCE_REASONS = [
  'Écart de comptage',
  'Casse ou perte',
  'Sortie non enregistrée',
  'Erreur de saisie',
] as const

/** Formate une quantité décimale canonique pour pré-remplir un champ de saisie (`10.000` -> `'10'`). */
export function editableQuantity(canonical: string | null | undefined): string {
  if (canonical === null || canonical === undefined || canonical.trim() === '') return '0'
  if (!canonical.includes('.')) return canonical
  const stripped = canonical.replace(/0+$/u, '').replace(/\.$/u, '')
  return stripped === '' || stripped === '-' ? '0' : stripped
}

/** Génère une référence de livraison lisible et unique à la seconde (`APP-20261211-001522`). */
export function defaultSupplyReference(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`
  const time = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`
  return `APP-${date}-${time}`
}

/** Parse une quantité positive stricte (> 0) pour un approvisionnement. */
export function parsePositiveStockQuantity(
  raw: string,
  integerOnly: boolean,
): { ok: true; value: FixedDecimal } | { ok: false; message: string } {
  const trimmed = raw.trim().replace(',', '.')
  if (trimmed === '') return { ok: false, message: 'Indiquez la quantité.' }
  try {
    const parsed = Quantity.parse(trimmed, 'quantity')
    if (parsed === null) return { ok: false, message: 'Indiquez la quantité.' }
    Quantity.forLine(parsed, integerOnly, 'quantity')
    return { ok: true, value: parsed }
  } catch (error) {
    if (error instanceof RuleViolation) return { ok: false, message: error.message }
    return { ok: false, message: 'Quantité invalide.' }
  }
}

/** Parse une quantité cible (>= 0) pour une mise à jour directe du stock physique. */
export function parseTargetStockQuantity(
  raw: string,
  integerOnly: boolean,
): { ok: true; value: FixedDecimal } | { ok: false; message: string } {
  const trimmed = raw.trim().replace(',', '.')
  if (trimmed === '') return { ok: false, message: 'Indiquez la quantité en stock.' }
  try {
    const parsed = Quantity.parse(trimmed, 'quantity')
    if (parsed === null) return { ok: false, message: 'Indiquez la quantité en stock.' }
    if (parsed.units < 0n) {
      return { ok: false, message: 'La quantité en stock ne peut pas être négative.' }
    }
    if (integerOnly && !parsed.isInteger()) {
      return {
        ok: false,
        message: 'Cet article se vend à l’unité : saisissez un nombre entier.',
      }
    }
    return { ok: true, value: parsed }
  } catch (error) {
    if (error instanceof RuleViolation) return { ok: false, message: error.message }
    return { ok: false, message: 'Quantité invalide.' }
  }
}

/** Quantité signée exacte (`target - current`), avec `+` ou `-` lisible. */
export function signedDeltaOf(currentCanonical: string, target: FixedDecimal): FixedDecimal {
  const current = Quantity.of(currentCanonical)
  return FixedDecimal.fromUnits(target.units - current.units, Quantity.SCALE)
}

/** Libellé lisible d'un écart signé (`+10`, `-2`, `0`). */
export function formatSignedDelta(delta: FixedDecimal): string {
  if (delta.isZero()) return '0'
  const text = quantityLabel(delta.canonical())
  return delta.isNegative() ? text : `+${text}`
}

export interface DirectStockPlanInput {
  item: Pick<CatalogItem, 'quantity_integer_only' | 'requires_expiry'>
  position: StockAvailability | null
  lotId: string | null
  targetText: string
  reason: string
  batchNumber?: string
  expiresOn?: string | null
}

export interface DirectStockErrors {
  quantity?: string
  lot?: string
  batchNumber?: string
  expiresOn?: string
  reason?: string
}

export type DirectStockPlan =
  | { ok: true; action: 'noop' }
  | {
      ok: true
      action: 'opening'
      quantity: string
      reason: string
      lot: { batchNumber: string; expiresOn: string | null } | null
    }
  | {
      ok: true
      action: 'adjustment'
      positionId: string
      lotId: string | null
      signedQuantity: FixedDecimal
      reason: string
    }
  | { ok: false; errors: DirectStockErrors }

/**
 * Prépare la mise à jour directe du stock d'un article à une quantité physique cible :
 * - Sans position existante : génère une ouverture (`RegisterOpeningStock`) si cible > 0, rien si 0 ;
 * - Avec position existante : calcule l'écart exact signé (`RegisterStockMovement` `ADJUSTMENT`),
 *   vérifie que le retrait ne touche jamais la marchandise réservée ni confiée à un poste.
 */
export function planDirectStockUpdate(input: DirectStockPlanInput): DirectStockPlan {
  const errors: DirectStockErrors = {}
  const parsed = parseTargetStockQuantity(input.targetText, input.item.quantity_integer_only)
  if (!parsed.ok) {
    errors.quantity = parsed.message
  }

  const trimmedReason = trimBlanks(input.reason)
  if (trimmedReason.length < REASON_MIN_LENGTH) {
    errors.reason = `Le motif est obligatoire (${REASON_MIN_LENGTH} caractères au moins).`
  } else if (trimmedReason.length > REASON_MAX_LENGTH) {
    errors.reason = `Le motif ne dépasse pas ${REASON_MAX_LENGTH} caractères.`
  }

  // Cas 1 : aucune position de stock existante -> stock initial si cible > 0.
  if (input.position === null) {
    if (parsed.ok && parsed.value.isZero()) {
      return { ok: true, action: 'noop' }
    }
    const batch = trimBlanks(input.batchNumber ?? '')
    const expiresOn = input.expiresOn ?? null
    let lot: { batchNumber: string; expiresOn: string | null } | null = null
    if (input.item.requires_expiry) {
      if (batch === '') errors.batchNumber = 'Numéro de lot obligatoire pour un article périssable.'
      if (expiresOn === null || expiresOn === '') {
        errors.expiresOn = 'Date d’expiration obligatoire pour un article périssable.'
      }
      if (batch !== '') lot = { batchNumber: batch, expiresOn }
    } else if (batch !== '') {
      lot = { batchNumber: batch, expiresOn }
    } else if (expiresOn !== null && expiresOn !== '') {
      errors.batchNumber = 'Indiquez le numéro de lot avec la date d’expiration.'
    }
    if (!parsed.ok || Object.keys(errors).length > 0) return { ok: false, errors }
    return {
      ok: true,
      action: 'opening',
      quantity: parsed.value.canonical(),
      reason: trimmedReason,
      lot,
    }
  }

  // Cas 2 : position existante -> écart signé sur le lot (si l'article a des lots) ou la position.
  const hasLots = input.position.lots.length > 0
  const selectedLot = hasLots
    ? (input.position.lots.find((entry) => entry.lot_id === input.lotId) ?? null)
    : null
  if (hasLots && selectedLot === null) {
    errors.lot = 'Choisissez le lot à mettre à jour.'
  }

  if (!parsed.ok) return { ok: false, errors }

  const currentOnHand = selectedLot !== null ? selectedLot.on_hand : input.position.on_hand
  const delta = signedDeltaOf(currentOnHand, parsed.value)
  if (delta.isZero()) {
    return { ok: true, action: 'noop' }
  }

  if (delta.isNegative()) {
    const avail =
      selectedLot !== null
        ? centralAvailable(
            Quantity.of(selectedLot.on_hand),
            Quantity.of(selectedLot.reserved),
            Quantity.of(selectedLot.offline_allocated),
          )
        : Quantity.of(input.position.central_available)
    const withdrawalUnits = -delta.units
    if (withdrawalUnits > avail.units) {
      const floorUnits = Quantity.of(currentOnHand).units - avail.units
      const floorLabel = quantityLabel(
        FixedDecimal.fromUnits(floorUnits < 0n ? 0n : floorUnits, Quantity.SCALE).canonical(),
      )
      errors.quantity = `Minimum possible : ${floorLabel} (${floorLabel} unité(s) sont déjà réservées pour des factures ou des postes).`
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    action: 'adjustment',
    positionId: input.position.stock_position_id,
    lotId: selectedLot?.lot_id ?? null,
    signedQuantity: delta,
    reason: trimmedReason,
  }
}

/** Retourne la quantité disponible en stock central, convertie en millièmes entiers (BigInt). */
export function stockUnits(canonical: string): bigint {
  try {
    return Quantity.of(canonical).units
  } catch {
    return 0n
  }
}

/** Quantité physique actuelle d'un article à partir de ses positions (0 si aucune position). */
export function totalOnHandOf(positions: readonly StockAvailability[]): string {
  let sum = 0n
  for (const row of positions) {
    sum += stockUnits(row.on_hand)
  }
  return FixedDecimal.fromUnits(sum, Quantity.SCALE).canonical()
}

/** Quantité disponible centrale d'un article à partir de ses positions (0 si aucune position). */
export function totalAvailableOf(positions: readonly StockAvailability[]): string {
  let sum = 0n
  for (const row of positions) {
    sum += stockUnits(row.central_available)
  }
  return FixedDecimal.fromUnits(sum, Quantity.SCALE).canonical()
}

/**
 * Produits du catalogue affichés et gérables depuis l'écran Stock : tous les articles actifs hors
 * prestations pures (`SERVICE`), quel que soit leur mode de stock actuel (`STOCKED`, `NONE`,
 * `MADE_TO_ORDER`).
 */
export function isStockableCatalogItem(
  item: Pick<CatalogItem, 'active' | 'category_code'>,
): boolean {
  return item.active && item.category_code !== 'SERVICE'
}

/** Normalise un texte pour une recherche insensible à la casse et aux accents. */
function foldSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
}

/** Recherche multi-mots insensible à la casse et aux accents (ex. « serum physio », « boitier »). */
export function matchesProductSearch(haystack: string, query: string): boolean {
  const words = foldSearchText(query)
    .split(/\s+/u)
    .filter((word) => word !== '')
  if (words.length === 0) return true
  const folded = foldSearchText(haystack)
  return words.every((word) => folded.includes(word))
}

/**
 * Construit la charge `UpdateCatalogItem` permettant d'activer automatiquement `stock_mode: 'STOCKED'`
 * sur un produit actif sans modifier aucun autre champ (prix, règle fiscale, unité, visibilité…).
 */
export function buildEnableStockTrackingPayload(
  item: CatalogItem,
  withCost: boolean,
): CatalogRequestPayload | null {
  const checked = validateCatalogForm({
    ...catalogFormFromItem(item),
    stockMode: 'STOCKED',
  })
  if (!checked.ok) return null
  return withCost
    ? checked.payload
    : { ...checked.payload, purchase_cost: item.purchase_cost ?? null }
}
