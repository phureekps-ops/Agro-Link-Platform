# LC1 – local checks

Run from repository root with Node 24. The optional tests use isolated developer dependencies and never access a live database.

    node --test backend/test/liveShow.test.js
    npm install --prefix tools/live-lc1 --no-save --no-package-lock @electric-sql/pglite@0.6.4 jsdom@31.3.0 express@5.3.0 qrcode-generator@2.0.4
    node tools/live-lc1/smoke.cjs
    node tools/live-lc1/integration.cjs
    node tools/live-lc1/ui.cjs

The SQL test builds a small isolated schema. HTTP replaces the session, catalog and DB with fixtures. UI uses jsdom. See docs/Live-Commerce.md for required staging checks. On staging set PUBLIC_SITE_URL, set frontend/js/live.js API origin for the test environment, confirm store_open with an approved shop, then run backend/db/grant_market_live_lc1.sql on staging only. Existing host permissions and policies must be tested with separate users before deployment.
