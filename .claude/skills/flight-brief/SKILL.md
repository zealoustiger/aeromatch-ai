---
name: flight-brief
description: Brief a flight for weather risk using the owner's ForeFlight connector, judge it against their saved personal minimums and aircraft capabilities, and save it to ClubHanger's /brief pages. Use when asked to "brief" a route, for "/flight-brief KSQL KTRK tomorrow 9am N2463S", "what's the biggest risk flying X to Y", or "should I fly to X on Saturday".
---

# Flight Brief

Produces one saved brief at `/brief/<id>` on ClubHanger: your assessment of the
flight's risks, each with options, plus a short summary of the biggest one.

**You decide the risks.** You read the whole briefing and judge which risks
exist, how serious each is for this pilot in this aircraft, and what to do about
them. Your risk list is what the page shows, and its worst severity is the
verdict.

The code also runs **limit checks** (`src/lib/brief/rules.ts`): arithmetic
against the pilot's saved minimums and the aircraft's limits. They are input to
you, not the answer. You must account for every failed one, either inside a risk
or set aside with a reason. You are expected to find risks no check covers.

Never state weather that is not in the material, and never call a flight safe.

## Inputs

Parse from the request: departure, destination, departure time, and optionally
cruise altitude, VFR/IFR, tail number and route.

- Convert the departure time to an ISO instant with an offset, in the departure
  airport's timezone. Check today's date first; do not guess it.
- Defaults when not given: VFR, the aircraft's ForeFlight default altitude, the
  primary aircraft, direct route.
- If a saved ForeFlight flight plan matches (`list_flights`), brief that plan by
  `flight_plan_id` instead of rebuilding it.
  Then add `--plan <flight_plan_id>` to the `ingest` command. A saved flight has
  one brief: ingesting it again refreshes that brief in place and clears the old
  assessment, so always redo step 4 afterwards.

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
   Aviation Weather Center, runs the limit checks against the saved minimums and
   that aircraft, saves the brief and prints JSON: `id`, `url`, `notes`,
   `minimums`, `aircraftCaps`, and the limit checks as `verdict` and `findings`.
   That verdict is the checks' alone. Yours comes from step 4.

4. **Assess the flight.** Get the full material:

   ```bash
   node --experimental-strip-types --no-warnings scripts/flight-brief.mjs material --id <id>
   ```

   It prints the flight, the pilot's minimums, the aircraft's capabilities, the
   limit checks (`check=<id>`), every station's METAR and TAF, the icing,
   turbulence, temperature and wind grids, terrain, advisories, PIREPs, TFRs,
   NOTAMs and data gaps. Read all of it, not just the checks. Then run the
   hour-by-hour re-score, which you need for any "wait" option:

   ```bash
   node --experimental-strip-types --no-warnings scripts/flight-brief.mjs scan --id <id>
   ```

   Write a JSON file:

   ```json
   {
     "headline": "One short line naming the single biggest risk, concrete (altitudes, place)",
     "summary": [
       {
         "text": "One fact, under 20 words, with its number",
         "view": "where that data is on the page (see below)",
         "change": "What would change it, or what to do about it, under 20 words"
       }
     ],
     "alternatives": ["up to 3 options for the flight as a whole, a few words each"],
     "risks": [
       {
         "id": "short-slug",
         "severity": "nogo | caution | info",
         "title": "Concrete, with the number and the place",
         "where": "KLVK, or 40-90 NM, or null",
         "section": "adverse | wx | winds | null",
         "bullets": ["2 to 4 short bullets: what it is, why it matters for this pilot and aircraft"],
         "options": ["2 to 4 ways to reduce this risk, most useful first"],
         "checks": ["ids of the limit checks this risk accounts for"],
         "quotes": [{ "label": "KSCK TAF", "raw": "verbatim text from the material, only if no listed check carries it" }]
       }
     ],
     "setAside": [{ "id": "<check id>", "reason": "why this failed check is not a real risk on this flight" }],
     "model": "<your model id>"
   }
   ```

   The summary is 2 or 3 bullets. Every bullet needs both a `view` and a `change`:
   - `view` sends the pilot to the data behind the bullet. Use `profile-icing`,
     `profile-turb`, `profile-temp` or `profile-wind` for anything by altitude,
     `wx` for METARs and TAFs, `winds`, `adverse` (SIGMETs, AIRMETs, PIREPs, TFRs,
     NOTAMs), `map`, `surface`, or `risk:<risk id>` for one of your risks.
   - `change` is the trigger or the option, on the same line: "If the freezing
     level drops to 6,000 ft, do not go", "File Modesto as the alternate".

   How to judge:
   - Fuel is never a risk and never a no-go. Assume full tanks. The `fuel` check is
     only a note; leave it out of your risks unless full tanks would not be enough.
   - List risks most important first. That order is the page's ranking.
   - `nogo` means this pilot should not make this flight as planned. Use it when
     a personal minimum or aircraft limit is broken, or when the hazard is one a
     prudent pilot would not accept (convective SIGMET on the route, icing with
     no ice protection). A broken personal minimum is a no-go unless you set the
     check aside with a concrete reason from the data.
   - Group checks that share one cause (a front, a marine layer) into one risk and
     list all their ids in `checks`. The page shows their numbers and raw reports
     under your risk, so do not retype METARs or TAFs.
   - Look for what the checks cannot see: trends across stations, a TAF that
     disagrees with the METAR, a tight temperature and dew point spread, forecasts
     about to expire, a hazard just off the route, several marginal items that add
     up. Add those as risks with `checks: []` and a `quotes` entry as evidence.
   - Options must be specific and true. For any "wait" or "leave earlier" option
     quote the scan: the first hour that risk clears and what the flight as a
     whole scores then. A wind shift that fixes one airport can break the other.
     Name alternates only if the material shows their forecast.
   - `section` puts the risk on a tab: `adverse` for SIGMETs, AIRMETs, icing,
     turbulence, PIREPs, TFRs and NOTAMs; `wx` for ceilings and visibility;
     `winds` for surface wind and winds aloft.
   - Short beats complete. No sentence over 20 words.
   - Missing data is a risk to list, never a pass. If `notes` from ingest says
     defaults were used or the tail is unknown, say so in `why`.
   - If nothing is a no-go or caution, say what the thinnest margin is as an
     `info` risk rather than leaving the list empty.

   Save it:

   ```bash
   node --experimental-strip-types --no-warnings scripts/flight-brief.mjs narrate --id <id> --file <analysis.json>
   ```

   If it is rejected for an unaccounted limit check, add that check id to the
   right risk's `checks`, or to `setAside` with a real reason, and save again.

5. **Reply** with your verdict, the headline, the two or three risks that drive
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
