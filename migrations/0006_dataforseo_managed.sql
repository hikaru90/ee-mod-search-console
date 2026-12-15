-- eigenEnterprise's DataForSEO account, paid from the credit (decision S8, plan/phase-seo-modules.md §3.3).
-- Add-only:
--  * dfs_connection.mode: 'own' (the company's API login + password, as before; every existing row) or
--    'managed' (requests go through eigenEnterprise Cloud and are billed from the prepaid credit; no
--    login is stored). login and credentials_sealed lose NOT NULL (an expand step), and a CHECK ties
--    them to the mode. The previous release reads a managed row as a login it cannot open: its tick
--    fails loud on it (kept in the job's last run), nothing is sent.
--  * dfs_settings.monthly_limit_eur: the monthly limit while managed (EUR as charged); own keeps
--    monthly_limit_usd. Nothing runs in a mode whose limit is not set (decision S6).
--  * dfs_spend.charged_eur: what the credit was charged for a request sent while managed; null = the
--    company's own account paid it (DataForSEO bills it directly).
--  * dfs_research.charged_eur: what one research took from the credit (0 on the company's own account).
ALTER TABLE "dfs_connection" ADD COLUMN "mode" text NOT NULL DEFAULT 'own' CHECK ("mode" IN ('own', 'managed'));
--> statement-breakpoint
ALTER TABLE "dfs_connection" ALTER COLUMN "login" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "dfs_connection" ALTER COLUMN "credentials_sealed" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "dfs_connection" ADD CONSTRAINT "dfs_connection_mode_login" CHECK (
	("mode" = 'own' AND "login" IS NOT NULL AND "credentials_sealed" IS NOT NULL)
	OR ("mode" = 'managed' AND "login" IS NULL AND "credentials_sealed" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "dfs_settings" ADD COLUMN "monthly_limit_eur" numeric(10, 2) CHECK ("monthly_limit_eur" IS NULL OR "monthly_limit_eur" > 0);
--> statement-breakpoint
ALTER TABLE "dfs_spend" ADD COLUMN "charged_eur" double precision;
--> statement-breakpoint
ALTER TABLE "dfs_research" ADD COLUMN "charged_eur" double precision NOT NULL DEFAULT 0;
