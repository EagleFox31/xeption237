-- ai_usage_quota_consume incrémente le compteur d'usage IA d'une session ou d'une IP.
-- anon et authenticated pouvaient l'exécuter : tout visiteur pouvait épuiser le quota d'un autre.
-- Seul appelant : supabase/functions/_shared/rateLimit.ts, avec la clé service.
REVOKE ALL ON FUNCTION public.ai_usage_quota_consume(text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_usage_quota_consume(text, text, text, timestamptz) TO service_role;
