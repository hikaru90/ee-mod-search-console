# Fixtures

DataForSEO's own example responses, copied from the "returns JSON structured like this" block of
each endpoint's page on https://docs.dataforseo.com/v3/ (fetched 2026-12-09):

| File | Page |
|---|---|
| `serp_google_organic_task_post.json` | /v3/serp/google/organic/task_post/ |
| `serp_google_organic_tasks_ready.json` | /v3/serp/google/organic/tasks_ready/ |
| `serp_google_organic_task_get_regular.json` | /v3/serp/google/organic/task_get/regular/ |
| `keywords_data_google_ads_search_volume_live.json` | /v3/keywords_data/google_ads/search_volume/live/ |
| `ai_optimization_chat_gpt_llm_responses_live.json` | /v3/ai_optimization/chat_gpt/llm_responses/live/ |
| `ai_optimization_chat_gpt_llm_scraper_live_advanced.json` | /v3/ai_optimization/chat_gpt/llm_scraper/live/advanced/ |
| `ai_optimization_llm_mentions_search_live.json` | /v3/ai_optimization/llm_mentions/search/live/ |

One change: the LLM Mentions example on the docs page is not valid JSON (two `answer` strings
hold unescaped `"`); those quotes are escaped here, nothing else is touched.

The tests build per-request answers from these files (`tests/helpers.ts`): task_post gets one task
per posted task with the posted parameters in `data` (as the docs describe), tasks_ready lists the
ids a test names.

Copied into the SEO module (2026-12-15) from the core repo's `company-modules/dataforseo/fixtures/`.
The DataForSEO Labs answers (keyword_ideas, bulk_keyword_difficulty) and appendix/user_data have no
file here: `dataforseo/dataforseo.spec.ts` builds them in the shape the docs list field by field
(checked 2026-12-15), so they are marked as built, not copied.
