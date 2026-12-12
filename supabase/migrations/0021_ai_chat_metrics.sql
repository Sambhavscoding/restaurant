-- Per-request AI chat observability metrics (no message text, replies, phone numbers, allergy details, table IDs, or guest IDs).
-- Allergy requests are recorded with intent = 'other' and reason_code = NULL so they are indistinguishable.

CREATE TABLE IF NOT EXISTS ai_chat_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  language text NOT NULL CHECK (language IN ('en', 'hi', 'bn', 'hinglish')),
  intent text NOT NULL CHECK (intent IN ('menu_query', 'propose_cart', 'out_of_scope', 'uncertain', 'other')),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'clarify', 'fallback', 'guardrail_block', 'rate_limit', 'timeout', 'error')),
  reason_code text CHECK (
    reason_code IS NULL OR reason_code IN (
      'disabled',
      'in_flight',
      'rate_limit',
      'daily_cap',
      'visit_cap',
      'invalid_output',
      'length_truncated',
      'reply_guardrail',
      'verifier_clarify',
      'model_error',
      'timeout'
    )
  ),
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  prompt_tokens integer NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  cached_prompt_tokens integer NOT NULL DEFAULT 0 CHECK (cached_prompt_tokens >= 0),
  completion_tokens integer NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  model_name text,
  prompt_version text,
  UNIQUE (restaurant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_metrics_rest_created
  ON ai_chat_metrics (restaurant_id, created_at DESC);

ALTER TABLE ai_chat_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_chat_metrics FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON ai_chat_metrics;
CREATE POLICY tenant_isolation ON ai_chat_metrics
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT ON ai_chat_metrics TO app_api_user;

CREATE OR REPLACE FUNCTION app.cleanup_expired_ai_chat_metrics()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  deleted_count integer;
BEGIN
  DELETE FROM public.ai_chat_metrics
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION app.cleanup_expired_ai_chat_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cleanup_expired_ai_chat_metrics() TO app_api_user;
