# E11 integration receipt

Secret-free evidence for [#104](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/104). Mainline integration gates and GitHub Actions CI (`verify`, `postgres-authority`, `verify-jm-endpoint`, live `check:tracker-truth`) passed on `origin/main` `d241431af4961c015f6194d44169ce66034f20f8` (run [`49242728292`](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/actions/runs/49242728292)). This earns fixture/CI `integration_verified` for E11 (`#104`) and the code/UI/export units E05–E08, E10A, E10B. It is **not** `field_accepted`, **not** live device proof, and **not** Phase A / Program `#90` completion.

| Field | Value |
| --- | --- |
| unit | E11 |
| issue | #104 |
| mainlineCommit | `d241431af4961c015f6194d44169ce66034f20f8` (`origin/main`, after PR #151 / #149) |
| historicalBaseCommit | `ae3d190d1f7ba25fb817095fe43cddc93139ee22` (`origin/codex/engineer-e10b-guide-preview`) |
| composedDomain | E08 `493ba66c91b28639d5742ea690abf8035f75326f` (includes E07 `4ef1f42498ba51402966bece8b7457f9bde2e30a`) |
| previous rejected head | `011416384bfb8395660c9352e915624aa54c9fd8` |
| environmentKind | fixture + CI isolation PostgreSQL 16 (`pgvector/pgvector:0.8.1-pg16`) |
| fixtureOrLive | fixture |
| capturedAt | 2026-12-14 (initial compose 2026-09-10) |
| liveProof | false |
| field_accepted | false |
| guideReadyGranted on assemble | false |
| review_ready treated as field_accepted | false |
| developer tests treated as field acceptance | false |
| integration_verified | yes (`origin/main` `d241431` + Actions CI run `49242728292` + fresh-worktree re-verification) |
| Phase A complete | no (E12 `#105` live read + PM field acceptance remain `NOT_RUN` / `BLOCKED-ON-USER`) |
| E12 live / E14 started | no (`SANGFOR_ALLOW_REAL_EXECUTION` unset; live read/write `NOT_RUN`) |
| supportedScope | fixture HCI existing + new-build path on `origin/main` with full CI (`verify`, `postgres-authority`, `verify-jm-endpoint`, Chromium Browser UI, live `check:tracker-truth`) |
| authorityManifestCensusDigest | `8d5f8a31dacc5ab8b38da78b9b9b6aa682dec6699c56e0a2a9a1cf31b5d0116c` (`tests/authority-manifest-lock.test.ts` 5/5 PASS) |

## Compose

Merge commit of independently reviewed E08 onto the rejected E11 persist harness. Conflict resolution did not invent assess/guide behavior:

- assess/guide/Word/required-observations: E08
- store/API/UI: persist stack
- overlapping E04/E05 blobs were already identical
- `tests/engineer-guide-export.test.ts`: E08
- `report-docx.ts` package relationships namespace: E08
- planner/product-adapter index re-exports: union without duplicate `ingestEngineerRequirements`

`runEngineerWorkflow` now calls, in order: `collectInventory` → `ingestEngineerRequirements` → `evaluateEngineerFormula` → `assessEngineerCase` → `buildEngineerGuide` → `saveEngineerCase` → `exportEngineerGuide`. Step status `ran` is set only after those functions return. File existence is not used.

Persist remaps readiness through `prepareEngineerCaseForPersistence` / `computeEngineerGuideDigest`. UI preview and Word/review JSON use that remapped document, whose steps come from `buildEngineerGuide`.

## Independent oracle

Hand arithmetic, not a pipeline golden. File sha256 `657deb4cd0e54bddb6675bccc946f129209910a6f56af28742525bdc451b6d7c`.

| Formula | Inputs | Expected |
| --- | --- | --- |
| confirmed-remaining-capacity | total 100 GiB, used 40 GiB | 60 GiB |
| confirmed-utilization-ratio | total 100 GiB, used 40 GiB | 40 percent |
| demand-headroom | remaining 60 GiB, demand 20 GiB | 40 GiB |

Unknown host fields stay unknown, not 0. Volume-status health PASS is not copied into capacity/HA assessments. Capacity formulas use provided 100/40/20 GiB operands, not inventory `size`.

## Tracking (existing fixture)

Requirement tracking is assessed-requirement coverage, not `requirements.length === 0 ? 0 : 1`. Executable-step tracking is tracked E07 steps / defined steps; empty `[]` is 0, not 100%. Required fields come from E03A inventory field status plus E03B `collectRequiredObservations` (host/CPU/RAM/storage/network/HA stay unsupported unless explicitly provided).

On the existing fixture run: 2/2 requirements assessed (rate 1), defined guide steps > 0 with requirementRefs/verify/stop/recovery (rate 1), `fieldAccepted` false, `completedNormally` false.

Requirement edit stales linked calculations through assessment `calculationRefs`. Collect failure keeps `completedNormally` false and now refuses Word (`COLLECTION_FAILED`); export success is not workflow success. Capacity assessment compares stored `calc-headroom` (40 GiB) to the parseable `>= 20 GiB` constraint.

## Commands

| commandOrProcedure | exitCode | pass/fail/not_run |
| --- | --- | --- |
| Independent `evaluateEngineerFormula` 100/40/20 GiB | 0 | 60 GiB / 40 percent / 40 GiB; missing used → `MISSING_INPUTS:used` |
| `TMPDIR=/home/jm/.cache/sangfor-e11 pnpm exec vitest run --config vitest.config.ts tests/engineer-workflow-e2e.test.ts` | 0 | pass (12/12) |
| related engineer + lock + boundary (`e2e`, `guide-export`, `persist`, `api`, `review-ui`, `contract`, `assessment`, `guide-grounding`, `calc`, `required-observations`, `hci-collection`, `requirements`, `authority-manifest-lock`, `runtime-boundary-contract`, `authority-migration-manifest`, `wiki-decomposition`) | 0 | pass (152) |
| `pnpm run lint` | 0 | pass |
| `pnpm run build` | 0 | pass |
| `pnpm run test:postgres:mandatory` | 1 | not_run (`MANDATORY_POSTGRES_DATABASE_REQUIRED`; no isolation DB). not_run ≠ PASS |
| `pnpm test` | — | **NOT re-run in full** this follow-up. Targeted lock + runtime-boundary now pass. skip≠PASS |
| historical 26-item workbook sha256 `20e99de99a04b349a4ec82bad18c383eddb869973498ba11aeb729ac2e4eda79` | — | not_run (file not in this tree). not_run ≠ PASS |

Skipped Vitest cases in the default suite are not counted as PASS.

## Follow-ups after ACCEPT WITH FOLLOW-UPS

| leftover | result |
| --- | --- |
| Word on collect-fail | Fixed. `exportEngineerGuide` returns `COLLECTION_FAILED` and writes no docx. Pipeline keeps `completedNormally === false`. |
| UNPARSEABLE_CONSTRAINT hides compare | Fixed. `%` now parses. E11 fixture constraint is `usable storage headroom >= 20 GiB`. Assess compares stored `calc-headroom` (40 GiB) to that requirement. |
| Authority lock census | Fixed. Lock rewritten with `deriveAuthorityManifestLock` + live `loadRepositoryCensus` (`fe7ce72a…`). E08 `exportEngineerGuide` / `writeConfinedDocxArchive` owned under generated-artifacts. |
| persistence `JSON.parse` | Fixed. Both sites use `parseRuntimeJson`. Not skipped. |
| `freshnessIssue: storedCalc ? undefined : stale` | Fixed. Observation freshness is voided only when the stored calculation is the compared current (`storedCalc.id === compareCurrentRef`). A known stale observation still reports `STALE_INPUT` even if a matching stored calc exists. Substitute path stays `derived` / `stored-calculation`. Unknown stays unknown. |

Neither leftover is BLOCKED. This receipt is still fixture evidence, not `field_accepted`.

## Artifact digests (inputs, not generated Word)

| path | sha256 |
| --- | --- |
| `tests/fixtures/engineer-workflow/e11-oracle.json` | `657deb4cd0e54bddb6675bccc946f129209910a6f56af28742525bdc451b6d7c` |
| `tests/fixtures/engineer-workflow/cases/existing-hci-health.json` | `82a4caecbe781fed57fbe3ebaf17fcb82b214f04a3acfb9cc330214fc6f9c45e` |
| `tests/fixtures/engineer-workflow/synthetic/existing-hci-inventory.json` | `567a5525c8ef8c52327a20648b02ce5b3aa14ed19b9e6c0a7634504864a698f0` |
| `tests/fixtures/engineer-workflow/synthetic/existing-hci-requirements.json` | `64c4e19c3c3cd83246dae1e4d1f9387661c8f53b8bb30d31529dc7e6b08316fd` |

Generated Word/JSON live under `TMPDIR` and are not retained as goldens.

## Mainline integration verification (2026-12-14)

Verified on `origin/main` `d241431af4961c015f6194d44169ce66034f20f8` (after PR [#151](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/pull/151) repaired live `check:tracker-truth` for `Refs #N` and closed [#149](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/149); `SANGFOR_ALLOW_REAL_EXECUTION` unset, no `.env` secrets loaded).

### GitHub Actions CI & CD on `main` (`d241431af4961c015f6194d44169ce66034f20f8`)

| Workflow / Job | Run / Job ID | Result | Verbatim evidence |
| --- | --- | --- | --- |
| CI / `verify` | [`49242728292`](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/actions/runs/49242728292) / `151492940851` | PASS | Lint 0; Vitest `457 passed \| 15 skipped (472)` (`3642 passed \| 102 skipped (3744)`, host-gated PG tests covered in `postgres-authority`); Reranker admission PASS; Build 0; `BLRO_READY_BROWSER_BOUNDARY_PASS`; `BLRO_DATA_SCOPE_BOUNDARY_PASS`; `check-source-hygiene: ok`; Browser UI (`pnpm run test:ui` Chromium) `3 passed (3)` files / `11 passed (11)` tests; `smoke-mcp-tools: ok (119 tools)`; MCP scorecard 0; `MCP_INVENTORY_TRUTH_PASS: 119 tools (54 write, 8 destructive)`; `TRACKER_TRUTH_PASS: parent #30 with 3 children` (offline); `TRACKER_TRUTH_PASS: parent #90 with 35 children` (live) |
| CI / `postgres-authority` | [`49242728292`](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/actions/runs/49242728292) / `151492941186` | PASS | `pgvector/pgvector:0.8.1-pg16`; non-bypass owner/runtime roles; backup reader write refusal; `NO BYPASSRLS`; `MANDATORY_POSTGRES_PASS` (`30 exact files, 167 tests, 0 skipped`, including `tests/mandatory-postgres/engineer-case-persistence.test.ts`); `BLRO_RLS_ISOLATION_PASS` (`41 derived tables, 693 exhaustive matrix cells`, including `BlroEngineerCase` & `BlroEngineerCaseArtifact`) |
| CI / `verify-jm-endpoint` | [`49242728292`](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/actions/runs/49242728292) / `151495409838` | PASS | Node 24 lint 0, test `457 passed \| 15 skipped (472)` (`3642 passed \| 102 skipped (3744)`), build 0 |
| CD (`build-and-publish`, `docs`, `docker-push`) | [`49242728334`](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/actions/runs/49242728334) | PASS | 3/3 jobs succeeded on `d241431` |

### Independent local fresh-worktree verification (`d241431`, Node v22.23.2, `SANGFOR_ALLOW_REAL_EXECUTION` unset)

| commandOrProcedure | exitCode | Result |
| --- | --- | --- |
| `pnpm install --frozen-lockfile && pnpm run db:generate` | 0 | PASS (`pnpm 10.28.1`, Prisma 6.19.3) |
| `pnpm run lint && pnpm run build` | 0 | PASS |
| `pnpm run smoke:mcp` | 0 | PASS (`smoke-mcp-tools: ok (119 tools)`) |
| `pnpm run check:browser-boundary && pnpm run check:data-scope-boundary && pnpm run check:hygiene` | 0 | PASS (`BLRO_READY_BROWSER_BOUNDARY_PASS`, `BLRO_DATA_SCOPE_BOUNDARY_PASS`, `check-source-hygiene: ok`) |
| `pnpm run check:mcp-scorecard && pnpm run check:mcp-inventory-truth` | 0 | PASS (`MCP_INVENTORY_TRUTH_PASS: 119 tools from the live stdio server (54 write, 8 destructive)`) |
| `pnpm run check:tracker-truth:offline && pnpm run check:tracker-truth` | 0 | PASS (`parent #30 with 3 children` offline; `parent #90 with 35 children` live) |
| Focused 18 engineer + apply + boundary + lock files (`e2e`, `calculations`, `assessment`, `guide-grounding`, `guide-export`, `case-persistence`, `case-api`, `required-observations`, `requirements`, `field-acceptance`, `operator-console-auth`, `operator-console-ui`, `hci/non-hci apply`, `authority-manifest-lock`, `runtime-boundary-contract`) | 0 | PASS (`18/18 files, 183/183 tests`) |
| `pnpm exec vitest run --config vitest.config.ts --testTimeout=15000` | 0 | PASS (`457 passed \| 15 skipped (472)`, `3642 passed \| 102 skipped (3744)`; local skipped PG/officecli/embedding host tests not counted as PASS; PG mandatory suite covered in CI `postgres-authority` above) |
| Representative E08 DOCX visual verification (`case-existing-hci`, revision `rev-e11-visual-1`, `soffice --headless --convert-to pdf` + `pdftoppm -png`) | 0 | PASS — exported `case-existing-hci-g-rev-e11-visual-1.docx` (sha256 `812865f081089f6c42332383b2fb5ad28625628c2cb3af13ac816fbac7f1ed48`, guide digest `282d93cc3736ade853dffab27d3071140bed5ca3482e05eca60fe522f4dd0f26`), 12 rendered pages visually inspected: Korean typography, red draft banner (`초안 — 문서 상태: blocked`), current state table (`100/40/20 GiB`, `unknown` host/HA fields), deterministic calc table (`60 GiB`, `40 percent`, `40 GiB`), requirements diff (`req-1 satisfied`, `req-2 unresolved`), non-grant signature block. Standalone OpenXML validator tool: `NOT_RUN` (not installed; not claimed as PASS). |
| Local `pnpm run test:ui` | 1 | `NOT_RUN` locally (host Playwright chromium revision mismatch); **PASS** in CI `verify` job (`151492940851`: `3/3 files, 11/11 tests`) |
| Historical 26-item customer workbook sha256 `20e99de99a04b349a4ec82bad18c383eddb869973498ba11aeb729ac2e4eda79` | — | `NOT_RUN` (file not in repo; synthetic replay remains separate; `#97` stays OPEN) |

## Unresolved (external / live / production ops — NOT part of E11 `#104` scope)

- `field_accepted` remains `false`; `liveProof` remains `false`; Phase A is **not** complete; Program `#90` remains OPEN.
- Live HCI / Janus read (`#95`, `#96`, `#105`) and PM HMAC field acceptance grant (`#105`) remain `NOT_RUN` (`BLOCKED-ON-USER`).
- Customer original 26-item Excel (`#97`) remains `NOT_RUN` (`BLOCKED-ON-USER`).
- Live production `blro` DB cutover (`#102`, `#108`) remains uncutover (`61/127`); CI `postgres-authority` proves isolation PostgreSQL 16 + RLS (`41/693`) only.
- E13 (`#106`) field-evidenced single reversible action selection and E14 (`#107`) separate PM-approved live device action + independent read-back remain `NOT_RUN` (`BLOCKED-ON-USER`).
