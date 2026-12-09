-- Search Console module: its tables (plan/phase-seo-modules.md §2). Runs as the module role with
-- search_path = mod_search_console (src/lib/module-host/migrations.ts), so names are unqualified and
-- nothing here can reach a core table; links to core data are plain ids. Add-only: a later change is
-- a new file, never an edit of this one.

-- One Search Console property per row: which site, whose Google sign-in, what is stored, the last sync.
CREATE TABLE "property" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	-- As Search Console names it: 'sc-domain:example.com' or 'https://example.com/'.
	"site_url" text NOT NULL UNIQUE,
	-- The host OAuth grant this property reads through: 'google:<owner id>' (src/lib/server/oauth).
	"connection_id" text NOT NULL,
	"query_country" boolean NOT NULL DEFAULT false,
	"query_device" boolean NOT NULL DEFAULT false,
	-- Earliest and latest day stored; NULL before the first day landed.
	"synced_from" date,
	"synced_through" date,
	-- search_console.sync_now asked for a sync at this time; the module's background tick runs it
	-- (beginSync clears it). NULL: nothing asked.
	"sync_requested_at" timestamp with time zone,
	-- The last sync: NULL before the first one.
	"sync_status" text CHECK ("sync_status" IN ('running', 'ok', 'failed')),
	"sync_started_at" timestamp with time zone,
	"sync_finished_at" timestamp with time zone,
	"sync_error" text,
	"created_at" timestamp with time zone NOT NULL DEFAULT now(),
	CHECK (("sync_status" IS NULL) = ("sync_started_at" IS NULL)),
	CHECK ("sync_error" IS NULL OR "sync_status" = 'failed')
);
--> statement-breakpoint
-- Every URL Google reported for a property.
CREATE TABLE "page" (
	"id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	"url" text NOT NULL,
	"first_seen" date NOT NULL,
	-- The Website module's page id when the URL is one of our pages (NULL: not ours, or not linked yet).
	"website_page_id" text,
	UNIQUE ("property_id", "url")
);
--> statement-breakpoint
-- Page totals per day (dimensions page,date): the truth for a page's numbers, never derived from
-- daily_query (Google hides rare queries, so query rows do not add up). CTR is not stored.
CREATE TABLE "daily_page" (
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	"day" date NOT NULL,
	"page_id" bigint NOT NULL REFERENCES "page" ("id") ON DELETE CASCADE,
	"clicks" integer NOT NULL CHECK ("clicks" >= 0),
	"impressions" integer NOT NULL CHECK ("impressions" >= 0),
	"position" double precision NOT NULL CHECK ("position" >= 0),
	PRIMARY KEY ("property_id", "day", "page_id")
);
--> statement-breakpoint
CREATE INDEX "daily_page_page_day" ON "daily_page" ("page_id", "day");
--> statement-breakpoint
-- Query rows per day (dimensions page,query,date, plus country/device when the property asks).
-- country/device are NULL when not pulled; NULLS NOT DISTINCT keeps one row per combination.
CREATE TABLE "daily_query" (
	"id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	"day" date NOT NULL,
	"page_id" bigint NOT NULL REFERENCES "page" ("id") ON DELETE CASCADE,
	"query" text NOT NULL,
	"country" text,
	"device" text,
	"clicks" integer NOT NULL CHECK ("clicks" >= 0),
	"impressions" integer NOT NULL CHECK ("impressions" >= 0),
	"position" double precision NOT NULL CHECK ("position" >= 0),
	UNIQUE NULLS NOT DISTINCT ("property_id", "day", "page_id", "query", "country", "device")
);
--> statement-breakpoint
CREATE INDEX "daily_query_property_query_day" ON "daily_query" ("property_id", "query", "day");
--> statement-breakpoint
CREATE INDEX "daily_query_page_day" ON "daily_query" ("page_id", "day");
