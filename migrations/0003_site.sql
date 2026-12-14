-- The site inventory (plan/phase-seo-modules.md §2.3): what is ON the site's pages, read from the
-- live site (its sitemap plus every URL Google reported), so the SEO tools judge coverage from the
-- pages' content and not only from their URLs. Add-only: three new tables, nothing existing changes.

-- One row per property: the last reading of its site, and an open request for one.
CREATE TABLE "site_crawl" (
	"property_id" uuid PRIMARY KEY REFERENCES "property" ("id") ON DELETE CASCADE,
	-- search_console.crawl_site asked at this time; the background tick runs it (beginCrawl clears it).
	"requested_at" timestamp with time zone,
	"status" text CHECK ("status" IN ('running', 'ok', 'failed')),
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error" text,
	CHECK (("status" IS NULL) = ("started_at" IS NULL)),
	CHECK ("error" IS NULL OR "status" = 'failed')
);
--> statement-breakpoint
-- Every URL read in the last reading (replaced as a whole by each successful one).
CREATE TABLE "site_page" (
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	-- The URL as listed (sitemap) or reported (Google).
	"url" text NOT NULL,
	-- Where fetching it ended after redirects; NULL when it could not be fetched.
	"final_url" text,
	"status_code" integer,
	"content_type" text,
	-- <link rel="canonical">, absolute; NULL when the page names none.
	"canonical" text,
	-- <meta name="robots"> (or X-Robots-Tag) says noindex.
	"noindex" boolean NOT NULL DEFAULT false,
	-- <html lang>.
	"lang" text,
	"title" text,
	"meta_description" text,
	"h1" text,
	-- Every <h2>, in page order.
	"h2s" jsonb NOT NULL DEFAULT '[]'::jsonb,
	-- The readable text (main/article when the page has one; never nav, header, footer, scripts).
	"main_text" text NOT NULL DEFAULT '',
	"word_count" integer NOT NULL DEFAULT 0,
	"in_sitemap" boolean NOT NULL,
	-- Google reported it (the page table).
	"in_search" boolean NOT NULL,
	-- Why it was not read (network error, not HTML, HTTP status); NULL when read.
	"error" text,
	"fetched_at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("property_id", "url")
);
--> statement-breakpoint
-- The site's internal links, as read from its pages' HTML (same site only).
CREATE TABLE "site_link" (
	"id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	"from_url" text NOT NULL,
	-- Absolute, without the #fragment.
	"to_url" text NOT NULL,
	"anchor" text NOT NULL,
	"nofollow" boolean NOT NULL,
	-- In nav/header/footer (site chrome) rather than the page's own content.
	"in_chrome" boolean NOT NULL
);
--> statement-breakpoint
CREATE INDEX "site_link_to" ON "site_link" ("property_id", "to_url");
--> statement-breakpoint
CREATE INDEX "site_link_from" ON "site_link" ("property_id", "from_url");
