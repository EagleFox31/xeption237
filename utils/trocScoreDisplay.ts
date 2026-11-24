/**
 * Pastille de score d'un dossier troc côté staff.
 *
 * Un dossier sans prix de référence (`no_base_price`) sort avec un score 0 :
 * affiché « 0 / 100 », il se lisait comme un appareil en ruine alors que
 * l'état n'a jamais été jugé (constaté le 2026-11-24). Il est donc présenté
 * comme une estimation à faire par le staff.
 */
import type { BlockerReason } from '../types';

export const TROC_SCORE_MAX = 100;
export const PENDING_ESTIMATE_LABEL = 'À estimer';

const PENDING_ESTIMATE_REASON: BlockerReason = 'no_base_price';

export type TrocScoreColor = 'green' | 'orange' | 'red';

export type TrocScoreDisplay = {
  label: string;
  color: TrocScoreColor;
  /** true = aucun prix trouvé : à estimer en boutique, pas un mauvais état. */
  pendingEstimate: boolean;
};

export const trocScoreDisplay = (request: {
  ai_score?: number | null;
  ai_score_color?: TrocScoreColor | null;
  blocker_reason?: string | null;
}): TrocScoreDisplay | null => {
  if (request.blocker_reason === PENDING_ESTIMATE_REASON) {
    return { label: PENDING_ESTIMATE_LABEL, color: 'orange', pendingEstimate: true };
  }
  if (request.ai_score == null) return null;
  return {
    label: `${request.ai_score}/${TROC_SCORE_MAX}`,
    color: request.ai_score_color ?? 'red',
    pendingEstimate: false,
  };
};
