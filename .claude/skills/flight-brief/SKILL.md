---
name: flight-brief
description: Brief a flight for weather risk using the owner's ForeFlight connector, judge it against their saved personal minimums and aircraft capabilities, and save it to ClubHanger's /brief pages. Use when asked to "brief" a route, for "/flight-brief KSQL KTRK tomorrow 9am N2463S", "what's the biggest risk flying X to Y", or "should I fly to X on Saturday".
---

# Flight Brief

Produces one saved brief at `/brief/<id>` on ClubHanger: a ranked list of rule-based
findings plus your written summary of the single biggest risk.

The split of work matters. **Fixed rules decide** the verdict and the findings
(`src/lib/brief/rules.ts`). **You explain and rank** them. Never state weather that
is not in the findings or their evidence, and never soften a no-go.

## Inputs

Parse from the request: departure, destination, departure time, and optionally
cruise altitude, VFR/IFR, tail number and route.

- Convert the departure time to an ISO instant with an offset, in the departure
  airport's timezone. Check today's date first; do not guess it.
- Defaults when not given: VFR, the aircraft's ForeFlight default altitude, the
  primary aircraft, direct route.
- If a saved ForeFlight flight plan matches (`list_flights`), brief that plan by
  `flight_plan_id` instead of rebuilding it.

## Steps

1. **Aircraft.** Call ForeFlight `list_aircraft` and pick the aircraft. If the tail
   is not in ClubHanger yet (step 3 prints a note saying so), save the
   `list_aircraft` result to a file and run
   `node --experimental-strip-types scripts/flight-brief.mjs sync-aircraft --file <file>`.

2. **Briefing.** Call ForeFlight `generate_flight_briefing` with the endpoints,
   `departure_time`, `cruise_altitude_ft`, `flight_rules` and `aircraft_id`. The
   result is large and is normally written to a tool-results file; use that path.
   If it came back inline, write the JSON to a scratch file.

3. **Ingest.** From the repo root:

   ```bash
   node --experimental-strip-types --no-warnings scripts/flight-brief.mjs ingest --file <briefing file> --tail <N-number>
   ```

   This parses the briefing, adds METARs, TAFs, G-AIRMETs and SIGMETs from the
   Aviation Weather Center, runs the rules against the saved minimums and that
   aircraft, saves the brief and prints JSON: `id`, `url`, `verdict`, `minimums`,
   `aircraftCaps`, `notes` and `findings` (each with `evidence`).

4. **Write the analysis.** Read every finding and its evidence, then write a JSON
   file:

   ```json
   {
     "headline": "One short line naming the single biggest risk, concrete (altitudes, place)",
     "why": "2 or 3 bullets, one per line, each under 20 words: the mechanism, then why the obvious workaround does or does not work",
     "whatWouldChangeIt": "1 or 2 bullets, one per line: the observable change that would flip it, with numbers from the pilot's minimums",
     "alternatives": ["up to 3 options, a few words each: delay, different altitude or route, IFR, drive"],
     "mitigations": { "<finding id>": ["optional: up to 2 short options for that risk that the page's rule-based options would miss"] },
     "rankedIds": ["finding ids, most important first"],
     "model": "<your model id>"
   }
   ```

   Rules for the writing:
   - Short beats complete. The page shows `why` as bullets and the pilot reads it
     in seconds; the detail lives in each risk. No sentence over 20 words.
   - The page already lists rule-based options under every risk (wait, file IFR,
     nearby VFR airports, smoother altitude). Use `mitigations` only to add
     something specific those rules cannot know, grounded in the evidence. Omit it
     otherwise.
   - Rank by what would actually hurt this pilot in this aircraft, not by score.
     Group findings that share one cause (a front, a marine layer) into one story.
   - Use only facts in the findings and evidence. Quote numbers exactly.
   - If the verdict is `go`, say what the thinnest margin is rather than "all clear".
   - If `notes` says defaults were used or the tail is unknown, say so in `why`.
   - Missing data (`category: "data"`) is a risk to mention, not a pass.
   - Before saying when a no-go clears, run
     `node --experimental-strip-types --no-warnings scripts/flight-brief.mjs scan --id <id>`.
     It re-scores the brief at each later departure hour. Reading one TAF by eye
     misses the other airport: a wind shift that fixes the destination can break
     the departure. Quote the first hour the scan shows clear, and its caveat.

   Then attach it:

   ```bash
   node --experimental-strip-types --no-warnings scripts/flight-brief.mjs narrate --id <id> --file <analysis.json>
   ```

5. **Reply** with the verdict, the headline, the two or three findings that drive
   it, and the brief's URL. State that it is a decision aid and not an official
   briefing. Keep it short: the page has the detail.

## Queue mode

The `/brief` pages cannot reach ForeFlight, so they queue jobs for a Claude
session. Triggered by "process my flight brief queue" or by
`scripts/flight-bridge.mjs` naming one job id. `FB` below is
`node --experimental-strip-types --no-warnings scripts/flight-brief.mjs`.

1. `FB jobs` lists queued jobs (the bridge gives you one id; then handle only that).
2. For each job, claim it with `FB job-start --id <id>`. If that fails, someone
   else has it: skip. Then by `kind`:

   - **`brief`** — `payload` is a saved ForeFlight flight. If
     `payload.departure_time` is null, brief the saved plan as is: call
     `generate_flight_briefing` with `flight_plan_id = payload.foreflight_plan_id`.
     Otherwise the pilot chose a new time: call it ad hoc with `flight.from`/`to`,
     `route`, `cruise_altitude_ft`, `flight_rules`, `aircraft_id =
     payload.foreflight_aircraft_id` and `departure_time = payload.departure_time`.
     Then run Steps 3 and 4 above, adding `--job <id>` to the `ingest` command
     (that links the brief and closes the job) with `--tail <payload.tail>`.
   - **`sync_flights`** — call `list_flights` with `{}` and run
     `FB sync-flights --file <result file> --job <id>`.
   - **`chat`** — run `FB chat-context --job <id>`; it prints the answering rules,
     the full brief context and the conversation. Answer the last PILOT message
     under those rules. For any "when" or "what time" question run `FB scan --id
     <brief id>` first. Use ForeFlight tools only if the question needs data the
     context lacks. Write the answer to a scratch file and run
     `FB chat-reply --job <id> --file <answer file>`.

3. If a job cannot be completed, run `FB job-fail --id <id> --error "<short reason>"`
   so the page stops waiting. Never leave a claimed job open.

## No ForeFlight?

If the ForeFlight connector is unavailable, say so, then run the free-data path
(Aviation Weather Center + GFS; no NOTAMs, TFRs or model icing grid):

```bash
node --experimental-strip-types --no-warnings scripts/flight-brief.mjs awc --from KSQL --to KTRK --alt 9500 --rules VFR --etd 2026-12-01T09:00:00-08:00 --tail N2463S
```

Then do steps 4 and 5 the same way.

## Notes

- All commands accept `--email <address>`. The default owner is
  `FLIGHT_BRIEF_OWNER_EMAIL` in `.env.local`, else the first `ADMIN_EMAILS` entry.
  It must be the account the pilot signs in to the site with: briefs are private
  to the owning account, so a brief saved under another address shows as 404.
- Minimums and aircraft capabilities are edited at `/brief/settings`. Saved briefs
  are re-scored against the current values every time they are opened.
- Tests: `node --experimental-strip-types --test src/lib/brief/*.test.ts`.
