-- Requires LC1 and grant_market_queue_ship_qs1.sql. No public listing until owner opts in.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE logistics.queue_parcel ADD COLUMN IF NOT EXISTS mahachai_depart time;
ALTER TABLE market.live_show
 ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other' CHECK(category IN ('shrimp','boat','fruit','meat','cold','food','wholesale','farm','other')),
 ADD COLUMN IF NOT EXISTS queue_id uuid REFERENCES logistics.truck_queue(queue_id) ON DELETE SET NULL,
 ADD COLUMN IF NOT EXISTS prep_minutes integer CHECK(prep_minutes BETWEEN 1 AND 720);
COMMIT;
