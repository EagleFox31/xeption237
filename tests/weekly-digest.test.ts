import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_STAFF_EVENT_TYPES,
  formatPlainNotification,
  type StaffNotification,
} from '../supabase/functions/_shared/staffNotify';
import {
  NOTIFY_EVENT_ALIASES,
  WAHA_DEFAULT_EVENT_TYPES,
  toNotifyEvent,
} from '../supabase/functions/_shared/staffNotifyChannels/waha';
import {
  formatTelegramNotification,
  telegramReplyMarkup,
} from '../supabase/functions/_shared/staffNotifyChannels/telegram';
import {
  WEEKLY_DIGEST_EVENT_TYPE,
  formatPlainWeeklyDigest,
  formatTelegramWeeklyDigest,
  isWeeklyDigest,
  WEEKLY_DIGEST_LIMITS,
  weeklyDigestFacts,
} from '../supabase/functions/_shared/weeklyDigest';
import type { NotificationEventType } from '../services/notificationService';

const MIGRATION_PATH = resolve(__dirname, '../supabase/migrations/20261114_001_weekly_digest.sql');
const CTX = { siteUrl: 'https://example.test' };
const EMOJI = /\p{Extended_Pictographic}/u;

/** Données fictives : boutiques et montants inventés. */
const weekly = (message?: string): StaffNotification => ({
  notification_id: '11111111-2222-4333-8444-555555555555',
  event_type: WEEKLY_DIGEST_EVENT_TYPE,
  title: 'Bilan de la semaine du 09/11 au 15/11',
  message:
    message ??
    [
      '*Boutique A & Co*',
      'Entrées : 1 000 F',
      'Sorties : 400 F',
      '',
      '*Total semaine*',
      'Entrées 1 000 F | Sorties 400 F | Boss 0 F',
      '',
      '*À noter*',
      '✅ Rien à signaler.',
    ].join('\n'),
  link_to_tab: 'analytics',
  link_to_id: null,
});

describe('Bilan hebdomadaire — mise en forme', () => {
  it('reconnaît le type weekly_digest et lui seul', () => {
    expect(isWeeklyDigest(weekly())).toBe(true);
    expect(isWeeklyDigest({ event_type: 'daily_digest' })).toBe(false);
  });

  it('Telegram : titre et sections en gras, texte échappé, emoji « À noter » conservé', () => {
    const text = formatTelegramNotification(weekly());
    expect(text.startsWith('<b>Bilan de la semaine du 09/11 au 15/11</b>\n\n')).toBe(true);
    expect(text).toContain('<b>Boutique A &amp; Co</b>');
    expect(text).toContain('<b>À noter</b>');
    expect(text).toContain('Entrées 1 000 F | Sorties 400 F | Boss 0 F');
    expect(text).not.toMatch(/\*/);
    expect(text).toContain('✅ Rien à signaler.');
  });

  it('garde une ligne vide entre sections et en écrase les doublons', () => {
    const text = formatTelegramWeeklyDigest(weekly('*A*\nx\n\n\n\n*B*\ny'), (t) => t);
    expect(text).toBe('<b>Bilan de la semaine du 09/11 au 15/11</b>\n\n<b>A</b>\nx\n\n<b>B</b>\ny');
  });

  it('ne met pas en gras une ligne qui contient seulement des astérisques internes', () => {
    const text = formatTelegramWeeklyDigest(weekly('Prix *promo* : 10 F'), (t) => t);
    expect(text.endsWith('Prix *promo* : 10 F')).toBe(true);
  });

  it('texte brut : balisage WhatsApp conservé, lien en dernière ligne', () => {
    const text = formatPlainNotification(weekly(), CTX);
    expect(text.split('\n')[0]).toBe('*Bilan de la semaine du 09/11 au 15/11*');
    expect(text).toContain('*Total semaine*');
    expect(text.endsWith('\n\nhttps://example.test/admin/analytics')).toBe(true);
    expect(text).toContain('✅ Rien à signaler.');
    expect(formatPlainWeeklyDigest(weekly())).not.toContain('https://');
  });

  it('pas de bouton « Vu » réservé au bilan journalier', () => {
    const markup = telegramReplyMarkup(weekly(), CTX);
    expect(JSON.stringify(markup)).not.toContain('callback_data');
    expect(markup.inline_keyboard[0][0].url).toBe('https://example.test/admin/analytics');
  });
});

describe('Bilan hebdomadaire — routage', () => {
  it('relayé par défaut sur Telegram et WhatsApp (type Notify report.weekly_digest)', () => {
    expect(DEFAULT_STAFF_EVENT_TYPES).toContain('weekly_digest');
    expect(WAHA_DEFAULT_EVENT_TYPES).toContain('weekly_digest');
    expect(NOTIFY_EVENT_ALIASES.weekly_digest).toBe('report.weekly_digest');
    const type: NotificationEventType = 'weekly_digest';
    expect(type).toBe(WEEKLY_DIGEST_EVENT_TYPE);
  });
});

describe('Migration 20261114_001 — contrat SQL', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('transactionnelle et rejouable', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.notify_weekly_digest(p_day date DEFAULT NULL)');
    expect(sql).toContain('ON CONFLICT (dedup_key) DO NOTHING');
    expect(sql).toMatch(/cron\.unschedule\(j\.jobid\) FROM cron\.job j WHERE j\.jobname = c_job_name/);
  });

  it('dedup par semaine ISO et lundi 07:00 UTC (08 h Douala)', () => {
    expect(sql).toContain("to_char(v_week_start, 'IYYY-\"W\"IW')");
    expect(sql).toContain("c_job_name     constant text := 'weekly-digest-monday'");
    expect(sql).toContain("c_schedule_utc constant text := '0 7 * * 1'");
    expect(sql).toContain("(now() AT TIME ZONE v_timezone)::date - 1");
  });

  it('réservée au service_role', () => {
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.notify_weekly_digest(date) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.notify_weekly_digest(date) TO service_role;');
    expect(sql).toMatch(/SECURITY DEFINER\s+SET search_path = public, pg_temp/);
  });

  it('ne lit aucune donnée client et n’écrit que dans admin_notifications', () => {
    expect(sql).not.toMatch(/customer_name|phone|device_model/);
    const writes = sql.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+[\w.]+/g) ?? [];
    expect(writes).toEqual(['INSERT INTO public.admin_notifications']);
  });

  it('message sans emoji (format validé par la direction)', () => {
    const body = sql.slice(sql.indexOf('AS $$'), sql.indexOf('$$;'));
    expect(body).not.toMatch(EMOJI);
  });
});

describe('Bilan hebdomadaire — événement WhatsApp (Trigenys Notify)', () => {
  const dated = (message?: string): StaffNotification => ({ ...weekly(message), created_at: '2026-11-16T07:00:00.000Z' });

  it('envoie la période et les sections, sans titre ni message bruts, ni lien', () => {
    const event = toNotifyEvent(dated(), CTX) as Record<string, unknown>;
    expect(event.type).toBe('report.weekly_digest');
    expect(event.resource).toEqual({ kind: 'report', id: '11111111-2222-4333-8444-555555555555' });
    expect(event.priority).toBe('normal');
    expect(event).not.toHaveProperty('actionUrl');
    expect(event.facts).toEqual({
      digestPeriod: 'du 09/11 au 15/11',
      digestSections: [
        { title: 'Boutique A & Co', lines: ['Entrées : 1 000 F', 'Sorties : 400 F'] },
        { title: 'Total semaine', lines: ['Entrées 1 000 F | Sorties 400 F | Boss 0 F'] },
        { title: 'À noter', lines: ['✅ Rien à signaler.'] },
      ],
    });
    expect(JSON.stringify(event)).not.toContain('Bilan de la semaine');
  });

  it('garde les gros montants, écarte une donnée de contact et le balisage', () => {
    const facts = weeklyDigestFacts(weekly('*A*\nBoss : 650 000 000 F\nAppeler +237 699 00 00 00\nmail@example.test\nPrix *promo*'));
    expect(facts?.digestSections).toEqual([{ title: 'A', lines: ['Boss : 650 000 000 F', 'Prix promo'] }]);
  });

  it('borne sections, lignes et longueur comme le contrat Notify', () => {
    const many = Array.from({ length: 20 }, (_, i) => `*S${i}*\n${Array(30).fill('x'.repeat(200)).join('\n')}`).join('\n\n');
    const facts = weeklyDigestFacts(weekly(many))!;
    expect(facts.digestSections).toHaveLength(WEEKLY_DIGEST_LIMITS.sections);
    expect(facts.digestSections[0].lines).toHaveLength(WEEKLY_DIGEST_LIMITS.linesPerSection);
    expect(facts.digestSections[0].lines[0].length).toBe(WEEKLY_DIGEST_LIMITS.line);
    // Puis l'événement entier repasse sous la limite d'entrée de Notify.
    const event = toNotifyEvent(dated(many), CTX);
    expect(new TextEncoder().encode(JSON.stringify(event)).length).toBeLessThanOrEqual(4000);
    expect((event.facts as { digestSections: unknown[] }).digestSections.length).toBeGreaterThan(0);
  });

  it('message sans section reconnue : aucun fait (Notify affiche son texte générique)', () => {
    expect(weeklyDigestFacts(weekly('texte libre'))).toBeUndefined();
  });
});

describe('Migration 20261116_001 — boutiques actives sans rapport', () => {
  const sql = readFileSync(
    resolve(__dirname, '../supabase/migrations/20261116_001_weekly_digest_silent_stores.sql'),
    'utf8',
  );
  const previous = readFileSync(MIGRATION_PATH, 'utf8');

  it('remplace la fonction sans toucher au job pg_cron, transactionnelle', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.notify_weekly_digest(p_day date DEFAULT NULL)');
    expect(sql).not.toMatch(/cron\.(schedule|unschedule)/);
  });

  it('garde le même contrat : dedup, droits, une seule écriture', () => {
    expect(sql).toContain('ON CONFLICT (dedup_key) DO NOTHING');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.notify_weekly_digest(date) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.notify_weekly_digest(date) TO service_role;');
    const writes = sql.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+[\w.]+/g) ?? [];
    expect(writes).toEqual(['INSERT INTO public.admin_notifications']);
  });

  it('signale dans « À noter » une boutique active sans aucun rapport de la semaine', () => {
    expect(sql).toContain("v_no_report_store        constant text   := '%s : aucun rapport cette semaine.'");
    expect(sql).toMatch(/WHERE s\.active\s+AND NOT EXISTS/);
    expect(sql).toContain('v_notes := v_notes || format(v_no_report_store, r.name);');
  });

  it('seul ajout par rapport à 20261114_001 : la constante et la boucle des boutiques muettes', () => {
    const fn = (s: string) => s.slice(s.indexOf('CREATE OR REPLACE FUNCTION'), s.indexOf('$$;'));
    const lines = (s: string) => fn(s).split(/\r?\n/); // le fichier d'origine peut être en CRLF
    const added = lines(sql).filter((l) => !lines(previous).includes(l));
    expect(added).toEqual([
      "  v_no_report_store        constant text   := '%s : aucun rapport cette semaine.';",
      '  -- Boutiques actives sans aucun rapport sur la semaine : sans cette ligne elles disparaissent du bilan',
      '    SELECT s.name',
      '      AND NOT EXISTS (',
      '    v_notes := v_notes || format(v_no_report_store, r.name);',
    ]);
  });

  it('message sans emoji', () => {
    expect(sql.slice(sql.indexOf('AS $$'), sql.indexOf('$$;'))).not.toMatch(EMOJI);
  });
});

describe('Migration 20261123_001 — emojis en tête des lignes « À noter »', () => {
  const sql = readFileSync(
    resolve(__dirname, '../supabase/migrations/20261123_001_weekly_digest_notes_emojis.sql'),
    'utf8',
  );
  const previous = readFileSync(
    resolve(__dirname, '../supabase/migrations/20261116_001_weekly_digest_silent_stores.sql'),
    'utf8',
  );
  const fn = (s: string) => s.slice(s.indexOf('CREATE OR REPLACE FUNCTION'), s.indexOf('$$;'));
  const lines = (s: string) => fn(s).split(/\r?\n/);
  const NOTE_CONSTANT = /^\s+(v_nothing_to_report|v_no_report_\w+|v_note_\w+)\s+constant text\s+:= '(.+)';$/;

  it('remplace la fonction sans toucher au job pg_cron, transactionnelle, même contrat', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.notify_weekly_digest(p_day date DEFAULT NULL)');
    expect(sql).not.toMatch(/cron\.(schedule|unschedule)/);
    expect(sql).toContain('ON CONFLICT (dedup_key) DO NOTHING');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.notify_weekly_digest(date) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.notify_weekly_digest(date) TO service_role;');
    const writes = sql.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+[\w.]+/g) ?? [];
    expect(writes).toEqual(['INSERT INTO public.admin_notifications']);
  });

  it('chaque type de ligne « À noter » a sa constante, ouverte par un emoji', () => {
    const notes = lines(sql).map((l) => NOTE_CONSTANT.exec(l)).filter((m): m is RegExpExecArray => m !== null);
    expect(notes.map((m) => m[1])).toEqual([
      'v_nothing_to_report',
      'v_no_report_week',
      'v_no_report_store',
      'v_note_cash_gap',
      'v_note_closing_mismatch',
      'v_note_no_inflow',
      'v_note_missing_report',
      'v_note_debts_up',
    ]);
    for (const m of notes) expect(m[2]).toMatch(/^\p{Extended_Pictographic}️? \S/u);
    expect(new Set(notes.map((m) => m[2].split(' ')[0])).size).toBe(notes.length); // un emoji distinct par type
    // Plus aucun libellé « À noter » rédigé inline : tout passe par les constantes.
    expect(fn(sql)).not.toMatch(/v_notes := v_notes \|\| format\('/);
  });

  it('les emojis tiennent lieu de puce : plus de tiret, et aucun emoji hors « À noter »', () => {
    expect(fn(sql)).not.toContain('v_bullet');
    expect(fn(sql)).toContain("('*À noter*' || v_line_separator || array_to_string(v_notes, v_line_separator))");
    const withEmoji = lines(sql).filter((l) => EMOJI.test(l));
    expect(withEmoji.length).toBeGreaterThan(0);
    expect(withEmoji.every((l) => NOTE_CONSTANT.test(l))).toBe(true);
  });

  it('ne change rien d’autre par rapport à 20261116_001', () => {
    const removed = lines(previous).filter((l) => !lines(sql).includes(l));
    // 4 constantes, 5 appels format() inline, 2 lignes d'assemblage
    expect(removed).toHaveLength(11);
    expect(removed.every((l) => /constant text|format\(|v_bullet/.test(l))).toBe(true);
    const added = lines(sql).filter((l) => !lines(previous).includes(l));
    expect(added.every((l) => NOTE_CONSTANT.test(l) || /v_note_|v_notes|À noter/.test(l))).toBe(true);
  });
});
