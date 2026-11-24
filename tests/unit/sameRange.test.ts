import { describe, expect, it } from 'vitest';
import { sameRange } from '../../supabase/functions/_shared/shopifySource.js';

describe('sameRange — qualificatifs de gamme', () => {
  it('accepte le même qualificatif, séparé ou collé au numéro', () => {
    expect(sameRange('Samsung Galaxy S20 FE 128Go', 'Galaxy S20 FE 5G')).toBe(true);
    expect(sameRange('Samsung galaxy s20fe', 'Galaxy S20 FE 5G')).toBe(true);
    expect(sameRange('iPhone 13promax 256', 'iPhone 13 Pro Max')).toBe(true);
    expect(sameRange('Galaxy S24ULTRA neuf', 'Galaxy S24 Ultra')).toBe(true);
  });

  it('rejette une autre gamme, même collée', () => {
    expect(sameRange('Samsung galaxy s20fe', 'Galaxy S20')).toBe(false);
    expect(sameRange('iPhone 13pro', 'iPhone 13 Pro Max')).toBe(false);
    expect(sameRange('iPhone 13', 'iPhone 13 Pro')).toBe(false);
  });

  it('ne découpe pas un mot sans chiffre devant', () => {
    expect(sameRange('Galaxy S20 fever edition', 'Galaxy S20')).toBe(true);
    expect(sameRange('AirPods compatibles Galaxy A15', 'Galaxy A15')).toBe(true);
  });
});
