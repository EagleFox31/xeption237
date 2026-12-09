import { describe, expect, it } from 'vitest';
import {
  MAX_CUSTOM_INSTALLMENTS,
  isValidScheduleDate,
  parseCustomSchedule,
  validateCustomSchedule,
} from '../supabase/functions/_shared/lockPayEnroll';

// Données fictives — aucun client réel, aucun appareil réel.
const SOLD_AT = new Date('2026-01-10T08:00:00.000Z'); // soldDay = 2026-01-10

describe('isValidScheduleDate', () => {
  it('accepte une date ISO courte valide', () => {
    expect(isValidScheduleDate('2026-02-15')).toBe(true);
    expect(isValidScheduleDate('2026-12-31')).toBe(true);
  });

  it('refuse un format non ISO ou une date impossible', () => {
    expect(isValidScheduleDate('15/02/2026')).toBe(false);
    expect(isValidScheduleDate('2026-2-5')).toBe(false);
    expect(isValidScheduleDate('2026-13-01')).toBe(false); // mois 13
    expect(isValidScheduleDate('2026-02-30')).toBe(false); // 30 février
    expect(isValidScheduleDate('')).toBe(false);
    expect(isValidScheduleDate(null)).toBe(false);
    expect(isValidScheduleDate(undefined)).toBe(false);
    expect(isValidScheduleDate(20260215)).toBe(false);
  });
});

describe('validateCustomSchedule', () => {
  it('accepte un échéancier valide dont la somme fait le total', () => {
    const res = validateCustomSchedule(
      [
        { due_date: '2026-02-10', amount_due_xaf: 50_000 },
        { due_date: '2026-03-10', amount_due_xaf: 45_000 },
        { due_date: '2026-04-10', amount_due_xaf: 40_000 },
      ],
      135_000,
      SOLD_AT,
    );
    expect(res.ok).toBe(true);
    expect(res.rows).toHaveLength(3);
    expect(res.rows?.reduce((a, r) => a + r.amount_due_xaf, 0)).toBe(135_000);
  });

  it('accepte une date = jour de vente (frontière basse)', () => {
    const res = validateCustomSchedule(
      [{ due_date: '2026-01-10', amount_due_xaf: 100_000 }],
      100_000,
      SOLD_AT,
    );
    expect(res.ok).toBe(true);
  });

  it('refuse total invalide', () => {
    expect(validateCustomSchedule([{ due_date: '2026-02-10', amount_due_xaf: 10 }], 0, SOLD_AT).error)
      .toBe('total_invalid');
    expect(validateCustomSchedule([{ due_date: '2026-02-10', amount_due_xaf: 10 }], -5, SOLD_AT).error)
      .toBe('total_invalid');
  });

  it('refuse une liste vide ou non tableau', () => {
    expect(validateCustomSchedule([], 100_000, SOLD_AT).error).toBe('schedule_empty');
    expect(validateCustomSchedule('x', 100_000, SOLD_AT).error).toBe('schedule_empty');
  });

  it('refuse trop de tranches', () => {
    const rows = Array.from({ length: MAX_CUSTOM_INSTALLMENTS + 1 }, (_, i) => ({
      due_date: `2026-${String((i % 12) + 1).padStart(2, '0')}-10`,
      amount_due_xaf: 1_000,
    }));
    expect(validateCustomSchedule(rows, rows.length * 1_000, SOLD_AT).error).toBe('schedule_too_many');
  });

  it('refuse une date invalide', () => {
    expect(validateCustomSchedule([{ due_date: '10/02/2026', amount_due_xaf: 100_000 }], 100_000, SOLD_AT).error)
      .toBe('schedule_date_invalid');
  });

  it('refuse une date antérieure au jour de vente', () => {
    expect(validateCustomSchedule([{ due_date: '2026-01-09', amount_due_xaf: 100_000 }], 100_000, SOLD_AT).error)
      .toBe('schedule_date_past');
  });

  it('refuse des dates non strictement croissantes', () => {
    const res = validateCustomSchedule(
      [
        { due_date: '2026-02-10', amount_due_xaf: 50_000 },
        { due_date: '2026-02-10', amount_due_xaf: 50_000 },
      ],
      100_000,
      SOLD_AT,
    );
    expect(res.error).toBe('schedule_date_order');
  });

  it('refuse un montant non entier ou <= 0', () => {
    expect(validateCustomSchedule([{ due_date: '2026-02-10', amount_due_xaf: 0 }], 100_000, SOLD_AT).error)
      .toBe('schedule_amount_invalid');
    expect(validateCustomSchedule([{ due_date: '2026-02-10', amount_due_xaf: 10.5 }], 100_000, SOLD_AT).error)
      .toBe('schedule_amount_invalid');
  });

  it('refuse une somme différente du total', () => {
    const res = validateCustomSchedule(
      [
        { due_date: '2026-02-10', amount_due_xaf: 50_000 },
        { due_date: '2026-03-10', amount_due_xaf: 40_000 },
      ],
      135_000,
      SOLD_AT,
    );
    expect(res.error).toBe('schedule_sum_mismatch');
  });
});

describe('parseCustomSchedule — saisie texte « montant date » par ligne', () => {
  it('parse un échéancier multi-lignes valide', () => {
    const text = '50000 2026-02-10\n45000 2026-03-10\n40000 2026-04-10';
    const res = parseCustomSchedule(text, 135_000, SOLD_AT);
    expect(res.ok).toBe(true);
    expect(res.rows).toEqual([
      { due_date: '2026-02-10', amount_due_xaf: 50_000 },
      { due_date: '2026-03-10', amount_due_xaf: 45_000 },
      { due_date: '2026-04-10', amount_due_xaf: 40_000 },
    ]);
  });

  it('tolère les suffixes k et les séparateurs', () => {
    const text = '50k = 2026-02-10\n85000 , 2026-03-10';
    const res = parseCustomSchedule(text, 135_000, SOLD_AT);
    expect(res.ok).toBe(true);
    expect(res.rows).toEqual([
      { due_date: '2026-02-10', amount_due_xaf: 50_000 },
      { due_date: '2026-03-10', amount_due_xaf: 85_000 },
    ]);
  });

  it('ignore les lignes vides', () => {
    const text = '\n60000 2026-02-10\n\n40000 2026-03-10\n';
    const res = parseCustomSchedule(text, 100_000, SOLD_AT);
    expect(res.ok).toBe(true);
    expect(res.rows).toHaveLength(2);
  });

  it('refuse une ligne sans date', () => {
    expect(parseCustomSchedule('50000', 50_000, SOLD_AT).error).toBe('schedule_line_invalid');
  });

  it('refuse une ligne sans montant lisible', () => {
    expect(parseCustomSchedule('2026-02-10', 50_000, SOLD_AT).error).toBe('schedule_amount_invalid');
  });

  it('propage les erreurs de validation (somme ≠ total)', () => {
    expect(parseCustomSchedule('50000 2026-02-10', 100_000, SOLD_AT).error).toBe('schedule_sum_mismatch');
  });

  it('refuse un texte vide', () => {
    expect(parseCustomSchedule('   ', 100_000, SOLD_AT).error).toBe('schedule_empty');
  });
});
