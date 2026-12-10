-- Bing Webmaster Tools as a second engine (the module shows Google AND Bing). Add-only:
--  * property.engine ('google' | 'bing'); every existing property is Google's (the only engine before).
--  * a unique index on (engine, site_url). The old UNIQUE (site_url) stays: the previous release
--    inserts with ON CONFLICT (site_url), which needs it, and runs against this schema during
--    blue/green and after a rollback. Dropping it is a later `-- ee:contract` file; until then one
--    site URL can be added for one engine only.
--  * bing_connection: the company's one Bing API key, sealed by the host (ctx.secrets), never plaintext.
ALTER TABLE "property" ADD COLUMN "engine" text NOT NULL DEFAULT 'google' CHECK ("engine" IN ('google', 'bing'));
--> statement-breakpoint
CREATE UNIQUE INDEX "property_engine_site_url" ON "property" ("engine", "site_url");
--> statement-breakpoint
CREATE TABLE "bing_connection" (
	-- One row per company.
	"id" smallint PRIMARY KEY CHECK ("id" = 1),
	-- The API key as the host sealed it (AES-256-GCM, key derived from TENANT_MASTER_KEY, bound to this module and secret name).
	"api_key_sealed" text NOT NULL,
	-- The admin who connected it (a core user id; a plain id, no foreign key across schemas).
	"connected_by" text NOT NULL,
	"connected_at" timestamp with time zone NOT NULL
);
