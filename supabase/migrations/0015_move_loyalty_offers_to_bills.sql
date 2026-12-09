-- Step 4: Move loyalty_card_offers onto bills.loyalty_offer_outcome and drop loyalty_card_offers.
BEGIN;

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS loyalty_offer_outcome text
  CHECK (loyalty_offer_outcome IN ('offered', 'accepted', 'declined'));

UPDATE bills b
SET loyalty_offer_outcome = lco.outcome,
    updated_at = now()
FROM loyalty_card_offers lco
WHERE lco.restaurant_id = b.restaurant_id
  AND lco.bill_id = b.id;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_card_offers;
REVOKE ALL ON TABLE loyalty_card_offers FROM app_api_user;
DROP TABLE IF EXISTS loyalty_card_offers;

COMMIT;
