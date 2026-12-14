-- "Plan for a keyword" (plans/types.ts): one row per plan a person asked for on the SEO page. The
-- background tick reads the site when needed, works out the plan and the finished change to the
-- site's source; Apply commits it (through the Website module's tools) and the tick deploys it; Undo
-- commits the reverse; N days after it went live the tick stores the keyword's numbers before and
-- after. Add-only: one new table, nothing existing changes.
CREATE TABLE "keyword_plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"property_id" uuid NOT NULL REFERENCES "property" ("id") ON DELETE CASCADE,
	-- As the person typed it (trimmed); the plan holds it normalized.
	"keyword" text NOT NULL,
	"status" text NOT NULL CHECK ("status" IN ('queued', 'reading_site', 'planning', 'ready', 'failed', 'applying', 'applied', 'undone')),
	-- The member who asked: the decision-model and model calls are theirs, the tick acts as them.
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	-- Planning started / the plan ended (ready or failed).
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"error" text,
	-- The keyword plan (keyword-plan/plan.ts KeywordPlan) and the verdict's structured fields.
	"plan" jsonb,
	"verdict" jsonb,
	-- The finished change: { app, repo, branch, rev, files: [{ path, before, after }], summary, notDone }.
	"change" jsonb,
	-- Why a ready plan has no change: { reason, hosts, apps }.
	"change_gap" jsonb,
	-- The Apply / Undo commit and its deploy: { app, repo, branch, parent, commit, url, by, at, deploy }.
	"applied" jsonb,
	"undo" jsonb,
	-- When the re-check is due (set when the applied change went live), and its numbers.
	"recheck_at" timestamp with time zone,
	"recheck" jsonb,
	CHECK ("error" IS NULL OR "status" = 'failed')
);
--> statement-breakpoint
CREATE INDEX "keyword_plan_property" ON "keyword_plan" ("property_id", "created_at" DESC);
--> statement-breakpoint
CREATE INDEX "keyword_plan_status" ON "keyword_plan" ("status", "created_at");
