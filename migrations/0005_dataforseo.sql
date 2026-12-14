-- DataForSEO in the SEO module (dataforseo/types.ts): keyword research (search volume, competition,
-- difficulty), the keywords the company decided to target, their ranks, and AI answers (GEO), on the
-- company's own DataForSEO account. Ported from the never-published hub module
-- company-modules/dataforseo (0001_dataforseo.sql) into this module's schema; every table is prefixed
-- dfs_ so it never meets the Search Console tables. Add-only: new tables and their first rows.

-- The company's DataForSEO API login (shown) and its login + password sealed by the host (ctx.secrets).
CREATE TABLE "dfs_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
	"login" text NOT NULL,
	"credentials_sealed" text NOT NULL,
	"connected_by" text NOT NULL,
	"connected_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
-- One row: nothing is sent to DataForSEO while monthly_limit_usd is null.
CREATE TABLE "dfs_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
	"monthly_limit_usd" numeric(10, 2) CHECK ("monthly_limit_usd" IS NULL OR "monthly_limit_usd" > 0),
	-- The domain whose ranks and AI citations count as ours (example.com; subdomains count too).
	"target_domain" text,
	-- Where research and tracking ask by default: a DataForSEO location (2276 = Germany) and language (de).
	"location_code" integer,
	"language_code" text,
	"track_ranks" boolean NOT NULL DEFAULT false,
	"rank_depth" integer NOT NULL DEFAULT 10 CHECK ("rank_depth" IN (10, 20, 30, 50, 100)),
	-- The AI engines the weekly GEO run asks; empty = no GEO run.
	"geo_engines" text[] NOT NULL DEFAULT '{}',
	"llm_responses_model" text,
	"updated_by" text,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
INSERT INTO "dfs_settings" ("id") VALUES (1);
--> statement-breakpoint
-- One row: which periods' jobs are done, what run_now asked for, the lease the tick holds while it
-- runs (both blue/green slots tick; one UPDATE decides), and each job's last outcome.
CREATE TABLE "dfs_schedule" (
	"id" smallint PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
	"ranks_day" date,
	"geo_week" text,
	"collect_at" timestamp with time zone,
	"requested" text[] NOT NULL DEFAULT '{}',
	"running_since" timestamp with time zone,
	"last_runs" jsonb NOT NULL DEFAULT '{}'::jsonb
);
--> statement-breakpoint
INSERT INTO "dfs_schedule" ("id") VALUES (1);
--> statement-breakpoint
-- Every keyword the module knows: found by research (idea), or decided on by a person (target,
-- dismissed). Its latest numbers sit on the row; the months are in dfs_volume.
CREATE TABLE "dfs_keyword" (
	"id" bigserial PRIMARY KEY,
	"keyword" text NOT NULL,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('idea', 'target', 'dismissed')),
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"search_volume" integer,
	-- Competition for ads as DataForSEO reports it (LOW | MEDIUM | HIGH); cost per click (USD).
	"competition" text,
	"cpc" double precision,
	-- DataForSEO's 0–100 estimate of how hard the top 10 is to reach.
	"keyword_difficulty" integer,
	-- DataForSEO's search intent (informational | navigational | commercial | transactional).
	"main_intent" text,
	"metrics_at" timestamp with time zone,
	UNIQUE ("keyword", "location_code", "language_code")
);
--> statement-breakpoint
CREATE INDEX "dfs_keyword_status" ON "dfs_keyword" ("status", "search_volume" DESC NULLS LAST);
--> statement-breakpoint
-- One keyword research: the seed terms a person typed and what it cost.
CREATE TABLE "dfs_research" (
	"id" bigserial PRIMARY KEY,
	"seeds" text[] NOT NULL,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"requested_by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"found" integer NOT NULL,
	"cost_usd" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dfs_research_keyword" (
	"research_id" bigint NOT NULL REFERENCES "dfs_research" ("id") ON DELETE CASCADE,
	"keyword_id" bigint NOT NULL REFERENCES "dfs_keyword" ("id") ON DELETE CASCADE,
	PRIMARY KEY ("research_id", "keyword_id")
);
--> statement-breakpoint
-- Monthly Google search volume, one row per keyword × month (Google Ads reports the last 12 months).
CREATE TABLE "dfs_volume" (
	"keyword_id" bigint NOT NULL REFERENCES "dfs_keyword" ("id") ON DELETE CASCADE,
	"year" integer NOT NULL,
	"month" integer NOT NULL CHECK ("month" BETWEEN 1 AND 12),
	"search_volume" integer,
	PRIMARY KEY ("keyword_id", "year", "month")
);
--> statement-breakpoint
-- Every answer DataForSEO sent for a request worth keeping, by the request's hash (method, path, body
-- and the period it is for), so the same request in the same period is never paid twice.
CREATE TABLE "dfs_raw" (
	"hash" text PRIMARY KEY,
	"endpoint" text NOT NULL,
	"response" jsonb NOT NULL,
	"cost_usd" double precision NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
-- The cost of every request DataForSEO answered (its top-level `cost`, USD), free ones included.
CREATE TABLE "dfs_spend" (
	"id" bigserial PRIMARY KEY,
	"endpoint" text NOT NULL,
	"cost_usd" double precision NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "dfs_spend_at" ON "dfs_spend" ("at");
--> statement-breakpoint
-- SERP tasks posted to DataForSEO's standard queue and not yet collected (keyword × day × engine).
CREATE TABLE "dfs_serp_task" (
	"id" text PRIMARY KEY,
	"keyword_id" bigint NOT NULL REFERENCES "dfs_keyword" ("id") ON DELETE CASCADE,
	"day" date NOT NULL,
	"engine" text NOT NULL,
	"depth" integer NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"collected_at" timestamp with time zone,
	UNIQUE ("keyword_id", "day", "engine")
);
--> statement-breakpoint
-- Day × keyword × engine: the first organic result on the target domain (position null = not within depth).
CREATE TABLE "dfs_rank" (
	"day" date NOT NULL,
	"keyword_id" bigint NOT NULL REFERENCES "dfs_keyword" ("id") ON DELETE CASCADE,
	"engine" text NOT NULL,
	"position" integer,
	"url" text,
	"depth" integer NOT NULL,
	"task_id" text NOT NULL,
	PRIMARY KEY ("day", "keyword_id", "engine")
);
--> statement-breakpoint
-- The questions the weekly GEO run asks AI engines.
CREATE TABLE "dfs_geo_question" (
	"id" bigserial PRIMARY KEY,
	"question" text NOT NULL,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"active" boolean NOT NULL DEFAULT true,
	"created_at" timestamp with time zone NOT NULL,
	UNIQUE ("question", "location_code", "language_code")
);
--> statement-breakpoint
-- One question × AI engine × ISO week as DataForSEO reported it: whether a listed brand entity carries
-- a URL on the target domain (null: the engine lists none), whether a cited source is on it, the cited
-- URLs and the start of the answer.
CREATE TABLE "dfs_geo_check" (
	"question_id" bigint NOT NULL REFERENCES "dfs_geo_question" ("id") ON DELETE CASCADE,
	"engine" text NOT NULL,
	"week" text NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('answered', 'no_data')),
	"model" text,
	"mentioned" boolean,
	"cited" boolean,
	"cited_urls" jsonb NOT NULL DEFAULT '[]'::jsonb,
	"answer_excerpt" text,
	"at" timestamp with time zone NOT NULL,
	PRIMARY KEY ("question_id", "engine", "week")
);
