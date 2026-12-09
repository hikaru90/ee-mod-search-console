-- Search Console module: initial tables (DRAFT, plan/phase-seo-modules.md §2).
--
-- ASSUMPTION (module tables, plan/phase-module-tables.md): table names are UNQUALIFIED on purpose.
-- The module-tables runner applies this file with search_path set to the module's own schema
-- (mod_search_console), in its own transaction, and records it in that schema's journal. Nothing
-- here may reference the core's tables (public.*); links to core data are plain ids
-- (page.website_page_id is the Website module's page id, read through the Website tools).
-- Expand-only, like drizzle/: a later change adds a new file, never edits this one.

CREATE TABLE property (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- As Search Console names it: 'sc-domain:example.com' or 'https://example.com/'.
  site_url text NOT NULL UNIQUE,
  -- The host OAuth service's connection id this property reads through (opaque to the module).
  connection_id text NOT NULL,
  query_country boolean NOT NULL DEFAULT false,
  query_device boolean NOT NULL DEFAULT false,
  -- Earliest and latest day stored; NULL before the first day landed.
  synced_from date,
  synced_through date,
  -- The last sync: NULL before the first one.
  sync_status text CHECK (sync_status IN ('running', 'ok', 'failed')),
  sync_started_at timestamptz,
  sync_finished_at timestamptz,
  sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((sync_status IS NULL) = (sync_started_at IS NULL)),
  CHECK (sync_error IS NULL OR sync_status = 'failed')
);

-- Every URL Google reported for a property.
CREATE TABLE page (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES property(id) ON DELETE CASCADE,
  url text NOT NULL,
  first_seen date NOT NULL,
  -- The Website module's page id when the URL is one of our pages (NULL: not ours, or not linked yet).
  website_page_id text,
  UNIQUE (property_id, url)
);

-- Page totals per day (Search Analytics dimensions page,date). The truth for a page's numbers:
-- never derived from daily_query (Google hides rare queries, so query rows do not add up).
-- CTR is not stored (clicks / impressions of the combined rows); position combines weighted by impressions.
CREATE TABLE daily_page (
  property_id uuid NOT NULL REFERENCES property(id) ON DELETE CASCADE,
  day date NOT NULL,
  page_id bigint NOT NULL REFERENCES page(id) ON DELETE CASCADE,
  clicks integer NOT NULL CHECK (clicks >= 0),
  impressions integer NOT NULL CHECK (impressions >= 0),
  position double precision NOT NULL CHECK (position >= 0),
  PRIMARY KEY (property_id, day, page_id)
);
CREATE INDEX daily_page_page_day ON daily_page (page_id, day);

-- Query rows per day (dimensions page,query,date, plus country/device when the property asks).
-- country/device are NULL when not pulled; NULLS NOT DISTINCT keeps one row per combination (Postgres 15+).
CREATE TABLE daily_query (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  property_id uuid NOT NULL REFERENCES property(id) ON DELETE CASCADE,
  day date NOT NULL,
  page_id bigint NOT NULL REFERENCES page(id) ON DELETE CASCADE,
  query text NOT NULL,
  country text,
  device text,
  clicks integer NOT NULL CHECK (clicks >= 0),
  impressions integer NOT NULL CHECK (impressions >= 0),
  position double precision NOT NULL CHECK (position >= 0),
  UNIQUE NULLS NOT DISTINCT (property_id, day, page_id, query, country, device)
);
CREATE INDEX daily_query_property_query_day ON daily_query (property_id, query, day);
CREATE INDEX daily_query_page_day ON daily_query (page_id, day);
