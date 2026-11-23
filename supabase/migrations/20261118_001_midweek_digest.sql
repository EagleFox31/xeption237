-- Migration 20261118_001_midweek_digest.sql
-- Bilan de mi-semaine des caisses : lundi → jour J (mercredi par défaut) comparé aux mêmes jours de la
-- semaine précédente, par boutique. Décision : docs/adr/ADR-006-midweek-digest.md.
--
-- Même chaîne que le bilan hebdomadaire (ADR-002) : une ligne admin_notifications (event_type
-- 'midweek_digest') → outbox notification_deliveries → notify-staff (in-app, Telegram, WhatsApp via
-- Trigenys Notify, type report.midweek_digest). Agrégats seulement, aucune donnée client.
--
-- Idempotente : CREATE OR REPLACE, REVOKE/GRANT rejouables, job cron désinscrit puis réinscrit par nom,
-- insertion protégée par dedup_key (une notification par semaine ISO).
-- Ordre de déploiement : Worker Trigenys Notify (type report.midweek_digest + routage) AVANT cette
-- migration, puis redéploiement de notify-staff.

BEGIN;

CREATE OR REPLACE FUNCTION public.notify_midweek_digest(p_day date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_timezone               constant text    := 'Africa/Douala';
  v_event_type             constant text    := 'midweek_digest';
  v_dedup_prefix           constant text    := 'midweek_digest';
  v_target_role            constant text    := 'responsable';
  v_link_to_tab            constant text    := 'analytics';
  v_created_by             constant text    := 'cron';
  -- Jours où un rapport de caisse est attendu (ISO : 1 = lundi … 7 = dimanche)
  v_report_isodows         constant int[]   := ARRAY[1, 2, 3, 4, 5, 6];
  -- Index = jour ISO
  v_day_names              constant text[]  := ARRAY['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  v_debt_open_statuses     constant text[]  := ARRAY['active', 'partial'];
  v_snapshot_remaining_key constant text    := 'remaining';
  v_numeric_pattern        constant text    := '^-?[0-9]+(\.[0-9]+)?$';
  v_total_min_stores       constant int     := 2;
  v_week_length_days       constant int     := 7;
  v_percent                constant numeric := 100;
  v_signed_format          constant text    := 'FMSG999990';
  -- Baisse des entrées (en %) à partir de laquelle la boutique est signalée dans « À noter »
  v_drop_alert_percent     constant numeric := 30;
  v_currency               constant text    := 'F';
  v_no_data                constant text    := 'pas de rapport';
  v_nothing_to_report      constant text    := 'Rien à signaler.';
  v_no_report_period       constant text    := 'Aucun rapport de caisse reçu depuis lundi.';
  v_no_report_store        constant text    := '%s : aucun rapport depuis lundi.';
  v_bullet                 constant text    := '- ';
  v_line_separator         constant text    := E'\n';
  v_block_separator        constant text    := E'\n\n';

  v_day          date;
  v_week_start   date;
  v_prev_start   date;
  v_prev_day     date;
  v_store_count  integer := 0;
  v_tot_in       numeric := 0;
  v_tot_out      numeric := 0;
  v_cmp_in       numeric := 0;
  v_cmp_prev_in  numeric := 0;
  v_new_stores   text[]  := ARRAY[]::text[];
  v_blocks       text[]  := ARRAY[]::text[];
  v_debt_lines   text[]  := ARRAY[]::text[];
  v_notes        text[]  := ARRAY[]::text[];
  v_sections     text[];
  v_count        integer := 0;

  r              record;
  v_lines        text[];
  v_in           numeric;
  v_out          numeric;
  v_prev_in      numeric;
  v_prev_out     numeric;
  v_has_prev     boolean;
  v_cur_day      date;
  v_day_in       numeric;
  v_day_prev_in  numeric;
  v_last_date    date;
  v_last_closing numeric;
  v_missing      text[];
  v_debt_count   integer;
  v_debt_total   numeric;
  v_prev_total   numeric;
  v_delta        numeric;
  v_delta_text   text;
  v_change       numeric;
BEGIN
  -- Le cron tourne le mercredi soir (heure de Douala) : le jour J est inclus.
  v_day        := coalesce(p_day, (now() AT TIME ZONE v_timezone)::date);
  v_week_start := date_trunc('week', v_day::timestamp)::date;
  v_prev_start := v_week_start - v_week_length_days;
  v_prev_day   := v_day - v_week_length_days;

  FOR r IN
    SELECT s.id, s.code, s.name
    FROM public.stores s
    WHERE s.active
      AND EXISTS (
        SELECT 1 FROM public.store_cash_reports c
        WHERE c.store_id = s.id
          AND (c.report_date BETWEEN v_week_start AND v_day OR c.report_date BETWEEN v_prev_start AND v_prev_day)
      )
    ORDER BY s.code
  LOOP
    -- 1. Totaux de la période et de la même période la semaine passée
    SELECT coalesce(sum(c.total_inflow), 0), coalesce(sum(c.total_outflow), 0)
      INTO v_in, v_out
    FROM public.store_cash_reports c
    WHERE c.store_id = r.id AND c.report_date BETWEEN v_week_start AND v_day;

    SELECT coalesce(sum(c.total_inflow), 0), coalesce(sum(c.total_outflow), 0), count(*) > 0
      INTO v_prev_in, v_prev_out, v_has_prev
    FROM public.store_cash_reports c
    WHERE c.store_id = r.id AND c.report_date BETWEEN v_prev_start AND v_prev_day;

    v_lines := ARRAY[format('*%s*', r.name)];
    IF v_has_prev THEN
      v_lines := v_lines || format('Entrées : %s %s (semaine passée : %s %s%s)',
        public._format_xaf(v_in), v_currency, public._format_xaf(v_prev_in), v_currency,
        CASE WHEN v_prev_in > 0
          THEN ', ' || to_char(round((v_in - v_prev_in) / v_prev_in * v_percent), v_signed_format) || ' %'
          ELSE '' END);
      v_lines := v_lines || format('Sorties : %s %s (semaine passée : %s %s)',
        public._format_xaf(v_out), v_currency, public._format_xaf(v_prev_out), v_currency);
    ELSE
      v_lines := v_lines || format('Entrées : %s %s (%s la semaine passée)',
        public._format_xaf(v_in), v_currency, v_no_data);
      v_lines := v_lines || format('Sorties : %s %s', public._format_xaf(v_out), v_currency);
    END IF;

    -- 2. Détail par jour : entrées du jour contre le même jour de la semaine passée
    FOR v_cur_day IN
      SELECT g::date FROM generate_series(v_week_start, v_day, interval '1 day') AS g
    LOOP
      SELECT c.total_inflow INTO v_day_in
      FROM public.store_cash_reports c WHERE c.store_id = r.id AND c.report_date = v_cur_day;
      IF NOT FOUND THEN v_day_in := NULL; END IF;
      SELECT c.total_inflow INTO v_day_prev_in
      FROM public.store_cash_reports c
      WHERE c.store_id = r.id AND c.report_date = v_cur_day - v_week_length_days;
      IF NOT FOUND THEN v_day_prev_in := NULL; END IF;
      IF v_day_in IS NOT NULL OR v_day_prev_in IS NOT NULL THEN
        v_lines := v_lines || format('%s : %s contre %s',
          initcap(v_day_names[extract(isodow FROM v_cur_day)::int]),
          CASE WHEN v_day_in IS NULL THEN v_no_data
            ELSE public._format_xaf(v_day_in) || ' ' || v_currency END,
          CASE WHEN v_day_prev_in IS NULL THEN v_no_data
            ELSE public._format_xaf(v_day_prev_in) || ' ' || v_currency END);
      END IF;
    END LOOP;

    -- 3. Caisse du dernier soir de la période
    SELECT c.report_date, c.closing_cash INTO v_last_date, v_last_closing
    FROM public.store_cash_reports c
    WHERE c.store_id = r.id AND c.report_date BETWEEN v_week_start AND v_day
    ORDER BY c.report_date DESC
    LIMIT 1;
    IF NOT FOUND THEN v_last_closing := NULL; END IF;
    IF v_last_closing IS NOT NULL THEN
      v_lines := v_lines || format('Caisse %s soir : %s %s',
        v_day_names[extract(isodow FROM v_last_date)::int], public._format_xaf(v_last_closing), v_currency);
    END IF;

    v_blocks := v_blocks || array_to_string(v_lines, v_line_separator);
    v_store_count := v_store_count + 1;
    v_tot_in  := v_tot_in + v_in;
    v_tot_out := v_tot_out + v_out;

    -- Comparaison à périmètre constant : seules les boutiques présentes les deux semaines
    IF v_has_prev THEN
      v_cmp_in      := v_cmp_in + v_in;
      v_cmp_prev_in := v_cmp_prev_in + v_prev_in;
      IF v_prev_in > 0 AND (v_prev_in - v_in) / v_prev_in * v_percent >= v_drop_alert_percent THEN
        v_notes := v_notes || format('%s : entrées en baisse de %s %% sur la même période.',
          r.name, round((v_prev_in - v_in) / v_prev_in * v_percent));
      END IF;
    ELSE
      v_new_stores := v_new_stores || r.name::text;
    END IF;

    -- 4. Rapports manquants depuis lundi
    v_missing := ARRAY[]::text[];
    FOR v_cur_day IN
      SELECT g::date FROM generate_series(v_week_start, v_day, interval '1 day') AS g
    LOOP
      IF extract(isodow FROM v_cur_day)::int = ANY (v_report_isodows)
         AND NOT EXISTS (
           SELECT 1 FROM public.store_cash_reports c
           WHERE c.store_id = r.id AND c.report_date = v_cur_day
         ) THEN
        v_missing := v_missing || v_day_names[extract(isodow FROM v_cur_day)::int];
      END IF;
    END LOOP;
    IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
      v_notes := v_notes || format('%s : pas de rapport %s.', r.name, array_to_string(v_missing, ', '));
    END IF;

    -- 5. Dettes clients (agrégat) : store_debts prime ; sinon debts_snapshot du dernier rapport,
    --    comparé au dernier rapport daté de J-7 ou avant
    SELECT count(sd.id), coalesce(sum(sd.amount_due - sd.amount_paid), 0)
      INTO v_debt_count, v_debt_total
    FROM public.store_debts sd
    WHERE sd.store_id = r.id AND sd.status = ANY (v_debt_open_statuses);
    v_prev_total := NULL;

    IF v_debt_count = 0 THEN
      SELECT count(e), coalesce(sum((e ->> v_snapshot_remaining_key)::numeric), 0)
        INTO v_debt_count, v_debt_total
      FROM (
        SELECT c.debts_snapshot FROM public.store_cash_reports c
        WHERE c.store_id = r.id AND c.report_date BETWEEN v_week_start AND v_day
        ORDER BY c.report_date DESC LIMIT 1
      ) last_report
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(last_report.debts_snapshot) = 'array' THEN last_report.debts_snapshot ELSE '[]'::jsonb END
      ) AS e
      WHERE (e ->> v_snapshot_remaining_key) ~ v_numeric_pattern
        AND (e ->> v_snapshot_remaining_key)::numeric > 0;

      IF EXISTS (
        SELECT 1 FROM public.store_cash_reports c WHERE c.store_id = r.id AND c.report_date <= v_prev_day
      ) THEN
        SELECT coalesce(sum((e ->> v_snapshot_remaining_key)::numeric), 0)
          INTO v_prev_total
        FROM (
          SELECT c.debts_snapshot FROM public.store_cash_reports c
          WHERE c.store_id = r.id AND c.report_date <= v_prev_day
          ORDER BY c.report_date DESC LIMIT 1
        ) prev_report
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(prev_report.debts_snapshot) = 'array' THEN prev_report.debts_snapshot ELSE '[]'::jsonb END
        ) AS e
        WHERE (e ->> v_snapshot_remaining_key) ~ v_numeric_pattern
          AND (e ->> v_snapshot_remaining_key)::numeric > 0;
      END IF;
    END IF;

    IF v_debt_count > 0 THEN
      v_delta_text := NULL;
      IF v_prev_total IS NOT NULL THEN
        v_delta := v_debt_total - v_prev_total;
        v_delta_text := CASE
          WHEN v_delta = 0 THEN 'stable'
          WHEN v_delta > 0 THEN format('+%s %s en 7 jours', public._format_xaf(v_delta), v_currency)
          ELSE format('-%s %s en 7 jours', public._format_xaf(abs(v_delta)), v_currency)
        END;
        IF v_delta > 0 THEN
          v_notes := v_notes || format('Dettes %s en hausse : relancer les plus anciennes.', r.name);
        END IF;
      END IF;
      v_debt_lines := v_debt_lines || format('%s : %s %s (%s %s%s)',
        r.name, public._format_xaf(v_debt_total), v_currency, v_debt_count,
        CASE WHEN v_debt_count = 1 THEN 'dette' ELSE 'dettes' END,
        CASE WHEN v_delta_text IS NULL THEN '' ELSE ', ' || v_delta_text END);
    END IF;
  END LOOP;

  -- Boutiques actives sans aucun rapport depuis lundi : sans cette ligne elles disparaissent du bilan
  FOR r IN
    SELECT s.name
    FROM public.stores s
    WHERE s.active
      AND NOT EXISTS (
        SELECT 1 FROM public.store_cash_reports c
        WHERE c.store_id = s.id AND c.report_date BETWEEN v_week_start AND v_day
      )
    ORDER BY s.code
  LOOP
    v_notes := v_notes || format(v_no_report_store, r.name);
  END LOOP;

  -- Assemblage
  v_sections := v_blocks;
  IF v_store_count >= v_total_min_stores THEN
    v_change := CASE WHEN v_cmp_prev_in > 0
      THEN round((v_cmp_in - v_cmp_prev_in) / v_cmp_prev_in * v_percent) END;
    v_sections := v_sections || format(E'*Total depuis lundi*\nEntrées %s %s | Sorties %s %s%s',
      public._format_xaf(v_tot_in), v_currency, public._format_xaf(v_tot_out), v_currency,
      CASE WHEN v_change IS NULL THEN ''
        ELSE format(' | Semaine passée %s %s (%s %% à boutiques égales)', public._format_xaf(v_cmp_prev_in), v_currency,
          to_char(v_change, v_signed_format)) END);
    IF coalesce(array_length(v_new_stores, 1), 0) > 0 AND v_change IS NOT NULL THEN
      v_notes := v_notes || format('Comparaison hors %s (%s la semaine passée).',
        array_to_string(v_new_stores, ', '), v_no_data);
    END IF;
  END IF;
  IF coalesce(array_length(v_debt_lines, 1), 0) > 0 THEN
    v_sections := v_sections || ('*Dettes clients*' || v_line_separator || array_to_string(v_debt_lines, v_line_separator));
  END IF;
  IF v_store_count = 0 THEN
    v_notes := v_notes || v_no_report_period;
  END IF;
  IF coalesce(array_length(v_notes, 1), 0) = 0 THEN
    v_notes := ARRAY[v_nothing_to_report];
  END IF;
  v_sections := v_sections || ('*À noter*' || v_line_separator || v_bullet
    || array_to_string(v_notes, v_line_separator || v_bullet));

  INSERT INTO public.admin_notifications (
    dedup_key, event_type, title, message, link_to_tab, link_to_id, target_role, created_by
  )
  VALUES (
    format('%s.%s', v_dedup_prefix, to_char(v_week_start, 'IYYY-"W"IW')),
    v_event_type,
    format('Bilan mi-semaine du %s au %s', to_char(v_week_start, 'DD/MM'), to_char(v_day, 'DD/MM')),
    array_to_string(v_sections, v_block_separator),
    v_link_to_tab,
    NULL, -- pas d'élément unique à ouvrir
    v_target_role,
    v_created_by
  )
  ON CONFLICT (dedup_key) DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.notify_midweek_digest(date) IS
  'Bilan de mi-semaine des rapports de caisse (lundi → jour J comparé aux mêmes jours de la semaine précédente) vers admin_notifications (midweek_digest, dedup par semaine ISO Africa/Douala). Agrégats seulement, aucune donnée client. Service-role / pg_cron seulement.';

REVOKE ALL ON FUNCTION public.notify_midweek_digest(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_midweek_digest(date) TO service_role;

-- Mercredi 21:30 UTC = 22:30 à Douala (UTC+1, sans heure d'été), après le bilan journalier de 22 h.
DO $$
DECLARE
  c_job_name     constant text := 'midweek-digest-wednesday';
  c_schedule_utc constant text := '30 21 * * 3';
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(j.jobid) FROM cron.job j WHERE j.jobname = c_job_name;
    PERFORM cron.schedule(c_job_name, c_schedule_utc, $cron$SELECT public.notify_midweek_digest();$cron$);
  ELSE
    RAISE NOTICE 'pg_cron absent : job % non planifié', c_job_name;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Planification de % impossible : %', c_job_name, SQLERRM;
END;
$$;

COMMIT;
