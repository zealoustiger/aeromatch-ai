# Alert pause — restore snapshot (2026-08-27)

**Update 2026-12-30:** Brian asked to turn every email on. Alerts open to everyone once
`EMAIL_POSTAL_ADDRESS` is set in Vercel (the address then appears in every alert footer) and the
site is redeployed. To pause again, set `EMAIL_ALLOWLIST` to the addresses that may still get
alerts. `EMAIL_OPEN_TYPES` is only needed while paused.
"Widen your search" is held for everyone (Brian, 2026-12-30: too few listings to widen to). Set
`EMAIL_HELD_TYPES` to an empty string to send it again. The rest of this file is history.

Alert email was paused for everyone except zealoustiger@gmail.com. Two layers:

1. **Code gate** (`EMAIL_ALLOWLIST` in `src/lib/email.ts` + `scraper/send-alerts.mjs`).
   Lift with `EMAIL_ALLOWLIST=""`.
2. **Data-layer pause** (below) — applied because the production deploy of the
   code gate was blocked. Every sender selects only `active`/`confirmed`, so
   `paused` rows are skipped. Prod has no `paused_until` column yet, so nothing
   auto-resumes these.

## Before restoring (added 2026-12-29)

- Restore the five rows with a recent window. Their `last_digest_at` stopped in
  August. The code now caps the window at one cadence plus 7 days, and setting it
  to a week ago makes the first email an ordinary weekly digest. Use this in place
  of the first line of the SQL below:
  `update alerts set status = 'confirmed', last_digest_at = now() - interval '7 days' where id in (`
- Rows saved by the partnership banner before 2026-12-29 carry a one-state label
  with the page's own path, so they match every state (or nothing). Look first:
  ```sql
  select id, context, source_path, status from alerts
  where context ~ '^partnership near [A-Z]{2}$' and source_path !~ 'state=';
  ```
  then point each one at the state in its label:
  ```sql
  update alerts set source_path = '/partnerships?state=' || right(context, 2)
  where context ~ '^partnership near [A-Z]{2}$' and source_path !~ 'state=';
  ```
- Stage the rollout without code: `EMAIL_ALLOWLIST` takes a comma-separated list
  of addresses. An empty string opens it to everyone.
- Set `CRON_SECRET` in production first. Without it anyone can trigger the crons.

## To restore, run:

```sql
update alerts set status = 'confirmed' where id in (
  'aa4a0fcf-4612-4543-bd41-70d5529dcaa4', -- go-bigred@live.com      /partnerships/state/tx
  'bd4d2d9e-68e1-4113-9119-2b93487d9ece', -- pgill7034@gmail.com     /partnerships?make=Cessna&model=172S+Skyhawk
  'c145593b-a3cc-42c8-934c-db6225967de4', -- pgill7034@gmail.com     /partnerships/<id>?watch=price
  'a96e1aa0-bb21-4c85-86ec-8a79fb448998', -- phenompilot022@gmail.com /partnerships
  'f0411a42-3268-4994-80d7-720f85897c08'  -- sknight2@gmail.com      /partnerships/state/ok
);
```

All five were `status='confirmed'` before the pause. Rows left untouched:
zealoustiger@gmail.com (allowlisted) and all `pending` rows (never emailable
until confirmed, and the code gate covers them once deployed).

## Daily match emails (separate switch)

`/api/cron/match-alert-digest` emails pilots about partnerships that may fit their post, and
owners about pilots who may fit theirs. It sends nothing until both of these are done:

1. Run the "Daily match emails" block at the end of `supabase/schema.sql`. It adds four columns
   and two private tables, and changes no existing data.
2. Set `EMAIL_OPEN_TYPES=match-alert` in Vercel and redeploy. This opens match emails only; every
   other alert stays paused. Remove it to stop them again.

Existing matches count, so the first run after step 2 emails everything that fits today.
