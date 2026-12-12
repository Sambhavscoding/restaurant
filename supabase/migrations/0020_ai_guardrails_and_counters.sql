-- AI waiter off switch, restaurant timezone, and atomic DB counters (counts only; no message text).

ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS ai_chat_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Kolkata';

ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS ai_message_count integer NOT NULL DEFAULT 0 CHECK (ai_message_count >= 0);

CREATE TABLE IF NOT EXISTS restaurant_ai_daily_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  usage_date date NOT NULL,
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, usage_date)
);

ALTER TABLE restaurant_ai_daily_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_ai_daily_usage FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON restaurant_ai_daily_usage;
CREATE POLICY tenant_isolation ON restaurant_ai_daily_usage
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE ON restaurant_ai_daily_usage TO app_api_user;
