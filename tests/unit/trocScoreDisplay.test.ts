import { describe, expect, it } from 'vitest';
import { trocScoreDisplay, PENDING_ESTIMATE_LABEL } from '../../utils/trocScoreDisplay';

describe('trocScoreDisplay', () => {
  it('dossier sans prix de référence → « À estimer », pas « 0/100 »', () => {
    expect(trocScoreDisplay({ ai_score: 0, ai_score_color: 'red', blocker_reason: 'no_base_price' })).toEqual({
      label: PENDING_ESTIMATE_LABEL,
      color: 'orange',
      pendingEstimate: true,
    });
  });

  it('score normal → « n/100 » avec sa couleur', () => {
    expect(trocScoreDisplay({ ai_score: 82, ai_score_color: 'green', blocker_reason: null })).toEqual({
      label: '82/100',
      color: 'green',
      pendingEstimate: false,
    });
  });

  it('autre refus (appareil hors service) → le score reste affiché', () => {
    expect(trocScoreDisplay({ ai_score: 0, blocker_reason: 'powers_off' })?.label).toBe('0/100');
  });

  it('aucun score → rien à afficher', () => {
    expect(trocScoreDisplay({ ai_score: null })).toBeNull();
  });
});
