# Repository Guidelines

## Workspace Defaults
- Also follow the shared workspace rules in `../AGENTS.md`.

## Project Structure & Module Organization
- Google Apps Script project; entrypoints in `src/Code.js` (`doPost` for ezyVet webhooks, `doGet` for sheet reads).
- Shared configuration and token helpers live in `src/Config.js`, cache handling in `src/ScriptCache.js`, constants in `src/CONSTANTS.js`.
- Domain logic is split by concern: webhook handlers in `src/Webhook-Actions/`, cron jobs in `src/Cron-Jobs/` (with `TomorrowsAppts/` submodules), and shared utilities in `src/Helpers/`.
- `src/appsscript.json` defines script metadata; keep it in sync with Apps Script when pushing/pulling.

## Build, Deploy, and Development Commands
- Follow `README.md` -> "Connecting to Apps Script" for owner identity,
  production/DEV editor links, the saved clasp login, API access and deployment
  boundaries. Both projects belong to `urbananimal@urbananimal.com`.
- On this WSL machine `/usr/bin/clasp` is unrelated software. Invoke the Google
  npm package explicitly; do not replace a working login without verifying it.
- The tracked `.clasp.json` has no script ID. Choose the target explicitly.
  Prefer read-only Apps Script API source/deployment inspection; a pull writes
  local files, and a push replaces all remote source. Use isolated local copies
  for inspection and confirm the target before any authorized upload.
- Pushing `main` or `develop` triggers the production or DEV deployment
  respectively. Connection instructions do not authorize a runtime change.
- The NDA time-based trigger entrypoint is `runAllNdaJobs`, which fills the
  `NDAs` sheet for DT, CH, and WC. Check the installed Apps Script triggers
  before changing their schedule; the former `executeNdaJobDt` and
  `executeNdaJobCh` functions have been removed.

## Coding Style & Naming Conventions
- JavaScript, 2-space indent, prefer `const`/`let` over implicit globals; camelCase for functions/vars; UPPER_SNAKE_CASE for constants.
- Keep functions small and pure where possible; centralize API calls in `Helpers/Fetch.js` to reuse retry/token logic.
- Log sparingly (`console.log`/`console.error`) and avoid printing client data; clean up debug statements before pushing.

## Testing & Verification
- Run `node tests/tech-appts.test.cjs` for tech family grouping, replay,
  concurrency, manual clearing, and partial-write recovery coverage. See the
  README's tech-family section for the DEV-only preview entrypoint.
- Run `node tests/nda-build.test.cjs` for NDA failure, pagination, and concurrent
  sheet-update coverage; run `node tests/token-broker.test.cjs` for shared-token
  regressions. These use synthetic services and do not write to live sheets.
- Follow `src/Cron-Jobs/TomorrowsAppts/README.md` for staged NDA validation and
  location-specific recovery entrypoints.
- For webhooks, replay recent payloads against `doPost` using a temporary endpoint and confirm `Webhook-Actions/*` paths behave as expected.
- For cron paths, run functions manually in the Apps Script editor and inspect the target sheets (`Cron-Jobs/*` modules).
- Watch execution logs for 401/429 handling and caching behavior before promoting to prod.

## Commit & Pull Request Guidelines
- Use short, imperative commits (e.g., “handle nda dev”) consistent with existing history; group related changes logically.
- PRs should state scope, risk, and how to validate (sheet name, webhook event, or cron job touched); include screenshots of sheet changes when UI-visible.
- Link to any tracking issue/task; call out config or trigger updates so deployers can mirror them post-merge.

## Security & Configuration Tips
- The broker credential is pulled from Google Secret Manager using `gcp_id`,
  `ezyvet_token_broker_secret_name`, and optional
  `ezyvet_token_broker_secret_version` (defaults to `latest`). Script Properties
  store only references and the broker URL; never commit raw tokens or sheet IDs.
- The legacy `secret_name` is deliberately set to
  `retired_ezyvet_issuer_do_not_use` in DEV and production. This prevents old
  deployments from issuing independent tokens, including the retained production
  v25 URL. Do not restore the old credential reference alongside broker consumers.
- Keep cached tokens isolated in `CacheService` and avoid logging payload contents containing PHI; rotate credentials promptly after incidents.
- YoLink is unused and intentionally parked, with no near-term plans to enable
  it. Live room updates must not call the retained helper. Manual speaker tests
  require explicit authorization; keep the helper for possible future reuse.
  YoLink SpeakerHub playback uses `yolink_uaid` and `yolink_uac_secret` script
  properties. Location-specific device-name properties are
  `yolink_speakerhub_ch_name`, `yolink_speakerhub_dt_name`, and
  `yolink_speakerhub_wc_name`; a location without a configured name remains
  silent. CH has historical device configuration; DT and WC
  have mappings in code but no devices. Playback announces the animal's ezyVet
  first name and mapped destination space, so never log playback payloads or add
  client identifiers or appointment descriptions. Playback failures must never
  make a successful room write fail.
