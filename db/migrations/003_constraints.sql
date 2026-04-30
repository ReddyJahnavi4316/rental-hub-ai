-- One area rating per tenant per property (upsert-safe)
-- Idempotent: safe if constraint already exists (e.g. client re-runs db:init)
DO $$ BEGIN
  ALTER TABLE area_ratings ADD CONSTRAINT area_ratings_tenant_property_unique UNIQUE (tenant_id, property_id);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- One review per user per property
DO $$ BEGIN
  ALTER TABLE reviews ADD CONSTRAINT reviews_tenant_property_unique UNIQUE (from_user_id, property_id);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
