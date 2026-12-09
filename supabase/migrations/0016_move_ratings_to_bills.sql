-- Step 5: Move ratings onto bills (rating_score, private_feedback, rated_at) and drop ratings.
BEGIN;

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS rating_score integer CHECK (rating_score BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS private_feedback text,
  ADD COLUMN IF NOT EXISTS rated_at timestamptz;

UPDATE bills b
SET rating_score = r.score,
    private_feedback = r.private_feedback,
    rated_at = r.created_at,
    updated_at = now()
FROM ratings r
WHERE r.restaurant_id = b.restaurant_id
  AND r.bill_id = b.id;

DROP POLICY IF EXISTS tenant_isolation ON ratings;
REVOKE ALL ON TABLE ratings FROM app_api_user;
DROP TABLE IF EXISTS ratings;

COMMIT;
