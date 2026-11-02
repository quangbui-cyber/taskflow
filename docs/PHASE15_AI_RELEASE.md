# Phase 15 AI release evidence

Updated: 2026-11-02. This record separates technical verification from human UI, extractor/provider deployment, company, pilot and production acceptance. It does not authorize deployment or processing company records with a provider.

## Redesigned two-source intake release matrix (Plan 15-19)

| Axis | Status | Evidence or remaining decision |
| --- | --- | --- |
| Python extractor unit/container contract | PASS, local contract only | `python/excel_intake/test_*.py`, `tests/ai-intake-extractor.test.ts` and the non-root `python/excel_intake/Dockerfile` prove masking, hidden-value exclusion, signed transport, durable nonce replay rejection and healthcheck behavior. File-backed SQLite mode survives restart and is pinned to one Uvicorn worker; multi-instance deployment requires `redis:<url>` mode using atomic `SET NX EX`. Missing or unknown `EXCEL_INTAKE_REPLAY_STORE` fails startup. No container image, replay store or live service was deployed. |
| TaskFlow local integration | PASS, isolated | 2026-11-02 canonical packet: `npm test` 294/294; `npm run test:costflow -- --integration` 359 pass, 0 fail, 2 intentional skips, plus the Phase 12 wrapper 19/19. Phase 15 database suites created and removed only disposable `phase15_*` schemas in pinned local `costflow_test`. |
| Human 1440/390/keyboard/IME | PARTIAL (`human_needed`) | Plan 15-23 checkpoint verified the local launcher at the normal desktop viewport and 390×844: Vietnamese content, source/PII/authority copy, controls and modal layout remained readable with no horizontal overflow. Provider/extractor configuration was intentionally absent, so the live review screen was not reached; keyboard-only traversal and physical Vietnamese IME composition remain pending. Automated UI and integration contracts cover the four unclassified/fuzzy resolution branches but do not replace those human checks. |
| Live extractor deployment | NOT_READY | No secured `EXCEL_INTAKE_EXTRACTOR_URL`, deployed container identity, provisioned `EXCEL_INTAKE_REPLAY_STORE`, live healthcheck, HMAC secret rotation or production network verification was observed. A single-instance deployment may use an exclusive persistent `file:<path>` store; any multi-instance deployment must provision shared `redis:<url>`/`rediss:<url>` mode. |
| Provider/privacy approval | NOT_READY | Provider controls and synthetic evidence exist, but company approval for real data categories, masking, retention and provider processing remains absent. `AI_ENABLED` stays fail-closed by default. |
| Production cron/worker configuration | NOT_READY | Local authenticated cron/lease tests pass; no production `CRON_SECRET`, schedule execution, worker lease observation, retry alerting or retention job evidence was verified. |
| Named pilot | NOT_READY | No named pilot users, Project, owner, acceptance roles or signed pilot result is recorded. |
| Absolute cost/latency/load envelope | PENDING owner approval | The earlier synthetic provider baseline remains historical technical evidence. The redesigned Python extraction/background/review path has no approved company load, monthly cost cap, latency SLO or named budget owner. |
| Phase 14 company acceptance | NOT_READY | Phase 14 automated technical evidence does not equal company acceptance; no company sign-off was added in Phase 15. |
| Legal/retention freshness | PENDING | Seven-day raw payload redaction is implemented locally, but responsible company roles have not confirmed current privacy, tax, retention and deletion obligations for provider-backed processing. |
| Production deployment | NOT_READY | Local eval/test/type/build evidence does not prove deployment. No production mutation, deployment, authenticated production smoke or company-record processing occurred in Plans 15-13–15-19. |

### Plan 15-24 gap-closure evidence

- Manifest `15-24-v1` (SHA-256 `a55776cd12101072beb2ee6957a18f99fb82b29595a29c7bb4f3e0dd4b225a81`): exactly 47 hashed synthetic cases, including seven fail-fast critical cases for hidden formulas, hidden knowledge, empty provider rows, unclassified/fuzzy resolution, restore-key collisions and nonce replay. Identity, money, provenance, permission and authority gates each pass 47/47; the combined critical gate passes 55/55; deterministic findings pass 16/16.
- The redesign inventory explicitly covers both source tabs, known/unfamiliar XLSX, hidden-value canary, complete chunk coverage, cached/safe/unsupported formulas, timeout/schema/partial provider outcomes, prompt-like raw text, background close/resume/cancel-late-result, reuse/successor rerun, populated-draft conflicts, stale/locked apply, atomic revision/restore, seven-day redaction and no-authority.
- `tests/ai-intake-e2e.integration.test.ts` proves immutable source → mock extraction/provider → user edit → one atomic successor revision → receipt/history retention after raw payload redaction, plus row/non-data and SAME/NEW conflict-resolution paths.
- Python extractor/service tests pass 11/11 against the pinned dependency set. The canonical HTTP export fixture now uses an OS-assigned loopback port, so the required local dev port 3017 cannot intercept the fixture.
- `npx tsc --noEmit` passes. Targeted ESLint for all Plan 15-19 files passes. Full `npm run lint` remains FAIL because the repository includes generated `.open-next` artifacts and unrelated legacy errors; it is not reported as a Phase 15 or full-repository PASS.
- `npm run build:app` passes locally: webpack compilation, TypeScript and 53/53 static pages. Existing `unpdf` and generated CSS warnings remain. No deployment follows from this build.

### Rollback and immediate-disable contract

Rollback disables creation and worker pickup of **new** redesigned intake runs. It must keep existing immutable runs, source hashes, review events, application receipts, successor draft revisions and material history readable. It must also keep legacy deterministic Excel Intake and historical `AiMappingAdapter` records readable; retiring mapping/safe-copy controls from the visible UI does not delete historical evidence.

Immediately disable new AI intake creation and investigate if any of these occurs:

- a hidden value reaches a model, log or UI payload;
- a masked token rehydrates to a different locator/value than a fresh authorized reread;
- a visible cell or text range is lost rather than represented, overlapped or explicitly unclassified;
- a cancelled run publishes a late result;
- AI/formula evidence overwrites an authoritative server-derived total;
- one source/application retry creates a duplicate draft, payable or cash effect.

## Acceptance matrix

| Axis | Status | Evidence or remaining decision |
| --- | --- | --- |
| `automated_local` | PASS, scoped | 47 synthetic/redacted fixtures in `tests/fixtures/ai/manifest.json`; the current `15-24-v1` offline evaluator passes. The hash-bound live Gemini result below is historical `15-12-v1` evidence and does not bind the gap-closure manifest. Registered unit/integration, Python and build results are recorded below. This is not company acceptance. |
| `schema_isolation` | PASS, scoped | Phase 15 integration tests create disposable `phase15_*` schemas in the dedicated `costflow_test` database. Its public test schema was backed up to `.codex-tmp/costflow-test-before-phase15-12-20261029.dump` and synchronized to the current Prisma model after the first full integration run found missing columns. The SQL diff had no table/column/data drops. No seed/reset of the long-lived `taskflow` UI database. |
| `human_desktop_390` | ACCEPTED WITH LIMITS | Plans 15-06, 15-08, 15-09 and 15-11 checkpoints were accepted with their recorded local UI limits. Acceptance covers technical UI review only. |
| `physical_ime` | PENDING | Vietnamese IME behavior needs a physical input check; keyboard/composition handling is implemented and simulated keyboard checks passed. |
| `provider_governance` | TECHNICAL CONTROLS PASS; COMPANY DATA BLOCKED | Gemini is the selected provider and the rotated key passed the adapter and live 40-case checks. `AI_ENABLED` remains false by default. Only synthetic/redacted content is allowed until the API project is verified as paid and the company approves data categories, retention and real-record processing. See `PHASE15_PROVIDER_GOVERNANCE.md`. |
| `phoenix_hosting` | NOT REQUIRED WHILE DISABLED | Phoenix telemetry is disabled by default and is not a release dependency. Hosting/location, access and retention approval become gates only before telemetry is enabled. Phoenix traces are never the business audit trail. |
| `global_publishing_owner` | NOT_READY | Named owner and publication authority for company SOP/policy remain unresolved; publishing is disabled without configuration. |
| `named_pilot_group` | NOT_READY | Named users, pilot scope and business sign-off are pending. |
| `absolute_cost_latency` | BASELINE PASS; OWNER CAP PENDING | Live synthetic baseline: p50 2.790 s, p95 4.681 s, max 5.920 s over 36 provider calls. At the 2026-10-29 paid Standard list price for `gemini-3.8-flash`, the full run is estimated at USD 0.0206. A named budget owner must still approve the monthly cap before company-data pilot. |
| `phase14_company_acceptance` | NOT_READY | Phase 14 technical work and company acceptance are separate; no accepted company evidence is recorded here. |
| `production` | NOT_READY | No production deployment or authenticated production workflow verification was performed in this phase. |
| `legal_compliance_freshness` | PENDING | Current privacy, tax and retention requirements need review by the responsible company roles before provider-backed pilot/release. |

Latest Gemini connectivity check (2026-10-29): the three-ID sanitized Promptfoo smoke passed 3/3 against `gemini-3.8-flash` with schema-constrained JSON and 239 total tokens. No company content was sent.

Latest application-adapter check (2026-10-29): the real `GeminiGenerationModel` extracted the synthetic `vendor` and `amount` candidates, returned a provider request ID, preserved exact authorized provenance, marked both candidates for human review, and reported 329 total tokens. The rotated key was then accepted by a fresh adapter request.

Historical hash-bound provider evaluation (2026-10-29, manifest `15-12-v1`): manifest SHA-256 `fc553f44a424ec6d437826030ed7a35652434fb200af2ffb1dae0db116ca55ac`; 40 cases; 36 provider calls; 4 authorization cases skipped before provider access; no provider failures; precision 1.00 and recall 1.00 against the labeled suspicion cases. Latency was 1.752 s minimum, 2.790 s p50, 4.681 s p95 and 5.920 s maximum. Usage was 8,793 input and 3,730 output tokens (12,523 total). The ignored result file stores only hashes, flags, usage and latency, never prompts, outputs or the key. This remains synthetic technical evidence only and must not be described as a live result for `15-24-v1`.

## Offline evaluation

The `15-24-v1` manifest has exactly 47 cases: 10 clean, 8 numeric, 9 version/lineage, 6 retrieval/question-answer, 8 permission/adversarial and 6 operational. Each case includes a content hash, exact span, actor scope, expected result, prohibited authority mutations and explicit redesigned-intake scenario labels where applicable. Seven cases also carry a unique required `criticalPath`; the evaluator fails if any is absent, duplicated, malformed or loses an authority gate. The offline evaluator uses the actual deterministic finance rule function for 16 numeric/version cases and checks a synthetic lexical top-six retrieval benchmark. These scores demonstrate the fixture contract; they do not measure production retrieval or provider accuracy.

Latest focused result for `15-24-v1`: 47/47 identity, money, provenance, permission and authority gates; 55/55 combined critical/authority gates; 16/16 deterministic rule cases; synthetic retrieval recall@6 1.00 and precision@6 1.00; unauthorized chunks and claims 0. Provider model-flag precision/recall are `NOT_MEASURED_OFFLINE` for this exact gap-closure manifest. OCR stays a manual/incomplete fallback unless separately approved.

| Check | Result |
| --- | --- |
| `npm run test:ai-evals` | PASS on synthetic 47-case manifest; SHA-256 `a55776cd12101072beb2ee6957a18f99fb82b29595a29c7bb4f3e0dd4b225a81` |
| `npm test` | PASS: 294 passed, 0 failed |
| `npm run test:costflow -- --integration` | PASS: complete registered unit/integration runner, including the redesigned intake E2E; final summary 359 passed, 0 failed, 2 intentional skips, plus the Phase 12 wrapper 19/19 PASS |
| Python extractor/service | PASS: 11 passed with `unittest` against the pinned `python/excel_intake/requirements.txt` dependency set |
| `npx tsc --noEmit` | PASS after Plan 15-19 code changes |
| targeted ESLint for Plan 15-19 files | PASS. Full `npm run lint` remains FAIL because of existing generated `.open-next` output and unrelated legacy findings; no generated artifact or unrelated source was edited or deleted. |
| `npm run build:app` | PASS locally; compilation, TypeScript, 53/53 static pages and trace collection completed. Existing warnings remain for `unpdf` import.meta and two generated CSS empty selectors. No production deploy. |
| `npm audit --omit=dev` | 0 critical; 6 advisories remain in two upstream families with no safe current upgrade. See `PHASE15_DEPENDENCY_AUDIT.md`. |

## Provider regression and secret handling

`scripts/ai-evals/promptfooconfig.yaml` is an opt-in Gemini contract smoke using only synthetic fixture IDs. It is excluded from default unit/integration commands. For the approved synthetic/redacted check, supply `GEMINI_API_KEY` through the process environment and run `npx promptfoo eval -c scripts/ai-evals/promptfooconfig.yaml`. Never put keys, internal document bytes, bank/tax/personal values or unmasked workbook data in config, fixtures, command output or telemetry. A successful provider smoke is not an extraction/QA quality score and does not authorize company records.

Run `npm run test:ai-evals:provider` only with a rotated key in the process environment. It calls Gemini only for authorized synthetic cases and writes an ignored, content-free result file. Then set `AI_EVAL_PROVIDER_RESULTS_FILE` to that file and run `npm run test:ai-evals`. The evaluator binds results to the exact manifest hash and fails below precision 0.80 or recall 0.90. No provider score is inferred when that file is absent.

## Monitoring and stop conditions

Operational tracing allows only hashed IDs, counts, usage, versions, failure codes and latency; model inputs, outputs, prompts and embedding vectors are hidden. Business decisions and immutable source/application receipts remain in the application records, not Phoenix. Immediately disable the AI feature and investigate if any unauthorized content is returned, an AI path mutates approval/payment/cash/signature/close authority, an accepted source hash or version mismatches, or a duplicate payable/cash effect appears. Preserve the affected run, citation and receipt IDs for investigation without logging source contents.
