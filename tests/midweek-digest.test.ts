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
import { formatTelegramNotification } from '../supabase/functions/_shared/staffNotifyChannels/telegram';
import {
  CASH_DIGEST_EVENT_TYPES,
  MIDWEEK_DIGEST_EVENT_TYPE,
  WEEKLY_DIGEST_EVENT_TYPE,
  isCashDigest,
  isWeeklyDigest,
} from '../supabase/functions/_shared/weeklyDigest';
import type { NotificationEventType } from '../services/notificationService';

const MIGRATION_PATH = resolve(__dirname, '../supabase/migrations/20261118_001_midweek_digest.sql');
const CTX = { siteUrl: 'https://example.test' };
const EMOJI = /\p{Extended_Pictographic}/u;

/** Données fictives : boutiques et montants inventés. */
const midweek = (message?: string): StaffNotification => ({
  notification_id: '22222222-3333-4444-8555-666666666666',
  event_type: MIDWEEK_DIGEST_EVENT_TYPE,
  title: 'Bilan mi-semaine du 16/11 au 18/11',
  message:
    message ??
    [
      '*Boutique A*',
      'Entrées : 1 000 F (semaine passée : 800 F, +25 %)',
      'Lundi : 600 F contre 500 F',
      '',
      '*Total depuis lundi*',
      'Entrées 1 000 F | Sorties 400 F | Semaine passée 800 F (+25 % à boutiques égales)',
      '',
      '*À noter*',
      '- Rien à signaler.',
    ].join('\n'),
  link_to_tab: 'analytics',
  link_to_id: null,
  created_at: '2026-11-18T21:30:00.000Z',
});

describe('Bilan mi-semaine — mise en forme commune aux bilans de caisse', () => {
  it('reconnu comme bilan de caisse, sans être confondu avec le bilan hebdomadaire', () => {
    expect(CASH_DIGEST_EVENT_TYPES).toEqual([WEEKLY_DIGEST_EVENT_TYPE, MIDWEEK_DIGEST_EVENT_TYPE]);
    expect(isCashDigest(midweek())).toBe(true);
    expect(isCashDigest({ event_type: WEEKLY_DIGEST_EVENT_TYPE })).toBe(true);
    expect(isCashDigest({ event_type: 'daily_digest' })).toBe(false);
    expect(isWeeklyDigest(midweek())).toBe(false);
  });

  it('Telegram : titre et sections en gras, aucun emoji', () => {
    const text = formatTelegramNotification(midweek());
    expect(text.startsWith('<b>Bilan mi-semaine du 16/11 au 18/11</b>\n\n')).toBe(true);
    expect(text).toContain('<b>Total depuis lundi</b>');
    expect(text).not.toMatch(/\*/);
    expect(text).not.toMatch(EMOJI);
  });

  it('texte brut : balisage WhatsApp conservé', () => {
    const text = formatPlainNotification(midweek(), CTX);
    expect(text.split('\n')[0]).toBe('*Bilan mi-semaine du 16/11 au 18/11*');
    expect(text).toContain('*À noter*');
  });
});

describe('Bilan mi-semaine — routage', () => {
  it('relayé par défaut sur Telegram et WhatsApp (type Notify report.midweek_digest)', () => {
    expect(DEFAULT_STAFF_EVENT_TYPES).toContain('midweek_digest');
    expect(WAHA_DEFAULT_EVENT_TYPES).toContain('midweek_digest');
    expect(NOTIFY_EVENT_ALIASES.midweek_digest).toBe('report.midweek_digest');
    const type: NotificationEventType = 'midweek_digest';
    expect(type).toBe(MIDWEEK_DIGEST_EVENT_TYPE);
  });

  it('événement WhatsApp : période et sections, sans lien ni texte brut', () => {
    const event = toNotifyEvent(midweek(), CTX) as Record<string, unknown>;
    expect(event.type).toBe('report.midweek_digest');
    expect(event).not.toHaveProperty('actionUrl');
    expect(event.facts).toEqual({
      digestPeriod: 'du 16/11 au 18/11',
      digestSections: [
        { title: 'Boutique A', lines: ['Entrées : 1 000 F (semaine passée : 800 F, +25 %)', 'Lundi : 600 F contre 500 F'] },
        {
          title: 'Total depuis lundi',
          lines: ['Entrées 1 000 F | Sorties 400 F | Semaine passée 800 F (+25 % à boutiques égales)'],
        },
        { title: 'À noter', lines: ['- Rien à signaler.'] },
      ],
    });
    expect(JSON.stringify(event)).not.toContain('Bilan mi-semaine');
  });
});

describe('Migration 20261118_001 — contrat SQL', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');
  const body = sql.slice(sql.indexOf('AS $$'), sql.indexOf('$$;'));

  it('transactionnelle et rejouable', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.notify_midweek_digest(p_day date DEFAULT NULL)');
    expect(sql).toContain('ON CONFLICT (dedup_key) DO NOTHING');
    expect(sql).toMatch(/cron\.unschedule\(j\.jobid\) FROM cron\.job j WHERE j\.jobname = c_job_name/);
  });

  it('dedup par semaine ISO, mercredi 21:30 UTC (22 h 30 Douala), jour J inclus', () => {
    expect(sql).toContain("to_char(v_week_start, 'IYYY-\"W\"IW')");
    expect(sql).toContain("v_dedup_prefix           constant text    := 'midweek_digest'");
    expect(sql).toContain("c_job_name     constant text := 'midweek-digest-wednesday'");
    expect(sql).toContain("c_schedule_utc constant text := '30 21 * * 3'");
    expect(sql).toContain('coalesce(p_day, (now() AT TIME ZONE v_timezone)::date)');
  });

  it('compare aux mêmes jours de la semaine précédente', () => {
    expect(sql).toContain('v_prev_start := v_week_start - v_week_length_days');
    expect(sql).toContain('v_prev_day   := v_day - v_week_length_days');
    expect(sql).toContain('v_drop_alert_percent     constant numeric := 30');
  });

  it('réservée au service_role', () => {
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.notify_midweek_digest(date) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.notify_midweek_digest(date) TO service_role;');
    expect(sql).toMatch(/SECURITY DEFINER\s+SET search_path = public, pg_temp/);
  });

  it('ne lit aucune donnée client et n’écrit que dans admin_notifications', () => {
    expect(sql).not.toMatch(/customer_name|phone|device_model/);
    const writes = sql.match(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+[\w.]+/g) ?? [];
    expect(writes).toEqual(['INSERT INTO public.admin_notifications']);
  });

  it('signale les boutiques actives muettes et le message est sans emoji', () => {
    expect(body).toContain("'%s : aucun rapport depuis lundi.'");
    expect(body).not.toMatch(EMOJI);
  });
});
