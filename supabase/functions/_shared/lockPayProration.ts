/**
 * Lock-Pay — proratisation des jours de déblocage.
 *
 * Décision produit (2026-12-09) : « paliers existants, pur backend ». Les jours de déblocage
 * ne sont plus choisis à la main après un paiement : ils sont DÉRIVÉS du montant encaissé.
 *
 *   jours achetés = montant payé ÷ tarif journalier
 *   tarif journalier = prix total du crédit ÷ durée totale du crédit (en jours)
 *
 * On émet ensuite avec le palier AUTORISÉ le plus proche (ex. 7/14/30). Contrainte dure :
 * l'app Android valide le code HORS LIGNE en énumérant `DEFAULT_ALLOWED_DURATIONS`
 * (`findValidUnlockCode`). Rester dans cet ensemble garantit zéro modification de l'app.
 *
 * Helper PUR et testable : aucune dépendance Supabase/Deno, toutes les entrées sont explicites.
 */
import { DEFAULT_ALLOWED_DURATIONS } from "./lockPayCode.ts";

export interface ProrationInput {
  /** Montant encaissé pour ce paiement (FCFA). */
  amountPaidXaf: number;
  /** Prix total du crédit = somme des montants dus de toutes les échéances (FCFA). */
  totalCreditXaf: number;
  /** Durée totale du crédit en jours (nb d'échéances × pas mensuel). */
  totalCreditDays: number;
  /** Paliers autorisés ; défaut = source unique `DEFAULT_ALLOWED_DURATIONS`. */
  allowedDurations?: readonly number[];
}

export interface ProrationResult {
  /** Jours réellement « achetés » par le montant (arrondi), avant mappage sur un palier. */
  daysBought: number;
  /** Palier autorisé retenu pour l'émission (toujours ∈ allowedDurations). */
  durationDays: number;
  /** true si les entrées étaient inexploitables → repli prudent sur le palier max. */
  fallback: boolean;
}

/** Paliers triés croissants, dédoublonnés, entiers strictement positifs. */
function sanitizeAllowed(allowed: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const d of allowed) {
    if (Number.isInteger(d) && d > 0 && !seen.has(d)) {
      seen.add(d);
      out.push(d);
    }
  }
  return out.sort((a, b) => a - b);
}

/**
 * Palier autorisé le plus proche de `days` (égalité → le plus grand, au bénéfice du client),
 * borné à [min, max] des paliers. Lève si la liste des paliers est vide.
 */
export function nearestAllowedDuration(days: number, allowed: readonly number[]): number {
  const sorted = sanitizeAllowed(allowed);
  if (sorted.length === 0) throw new Error("allowedDurations vide");
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  if (!Number.isFinite(days) || days <= min) return min;
  if (days >= max) return max;
  let best = min;
  let bestDist = Infinity;
  for (const d of sorted) {
    const dist = Math.abs(d - days);
    if (dist < bestDist || (dist === bestDist && d > best)) {
      best = d;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Calcule les jours de déblocage à émettre à partir du montant payé et des conditions du crédit,
 * puis mappe sur le palier autorisé le plus proche. Ne mute pas l'entrée.
 */
export function prorateUnlockDays(input: ProrationInput): ProrationResult {
  const allowed = input.allowedDurations ?? (DEFAULT_ALLOWED_DURATIONS as readonly number[]);
  const sorted = sanitizeAllowed(allowed);
  if (sorted.length === 0) throw new Error("allowedDurations vide");
  const max = sorted[sorted.length - 1];

  const { amountPaidXaf, totalCreditXaf, totalCreditDays } = input;

  // Entrées inexploitables (données incohérentes) : un paiement a bien eu lieu, donc repli
  // prudent sur le palier max — le cas courant est une échéance pleine ≈ durée totale d'un mois.
  if (
    !Number.isFinite(amountPaidXaf) || amountPaidXaf <= 0 ||
    !Number.isFinite(totalCreditXaf) || totalCreditXaf <= 0 ||
    !Number.isFinite(totalCreditDays) || totalCreditDays <= 0
  ) {
    return { daysBought: max, durationDays: max, fallback: true };
  }

  const daysBought = Math.round((amountPaidXaf / totalCreditXaf) * totalCreditDays);
  const durationDays = nearestAllowedDuration(daysBought, sorted);
  return { daysBought, durationDays, fallback: false };
}
