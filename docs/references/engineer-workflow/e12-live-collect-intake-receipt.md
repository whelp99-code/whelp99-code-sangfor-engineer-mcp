# E12 live-collect start intake receipt

Secret-free evidence for [#105](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/105) (collect path also Refs [#95](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/95)). Live collect is `NOT_RUN`. This is not field acceptance.

| Field | Value |
| --- | --- |
| unit | E12 |
| issue | #105 |
| baseCommit | `5b51cfce25a5a8d726cd36c7f9faf694d58853f2` (PR #139 tip) |
| environmentKind | fixture start-intake code |
| fixtureOrLive | fixture |
| liveRead | not_run |
| field_accepted | false |
| integration_verified | no |
| Phase A complete | no |
| E14 started | no |
| mutationDispatchCount | 0 |
| SANGFOR_ALLOW_REAL_EXECUTION | unset / refused when set |

## What this increment does

- Adds `evaluateEngineerLiveCollectStart` / `startEngineerLiveCollect`.
- Missing Jae-owned intake returns `LIVE_COLLECT_INTAKE_INCOMPLETE` with the six field ids.
- `startEngineerLiveCollect` does not call `collect` or `fetch`. Complete intake still returns `LIVE_COLLECT_INTAKE_COMPLETE_NOT_STARTED` (no GET).
- `runEngineerWorkflow({ liveCollectStart: true })` refuses before the inventory client is used.
- `fieldAccepted` stays false. No apply tool.

## Commands

| commandOrProcedure | exitCode | pass/fail/not_run |
| --- | --- | --- |
| `TMPDIR=/home/jm/.cache/sangfor-e13-intake pnpm exec vitest run --config vitest.config.ts tests/engineer-live-collect-intake.test.ts tests/engineer-collect-bind.test.ts tests/engineer-field-acceptance.test.ts tests/engineer-workflow-e2e.test.ts` | 0 | pass (53) |
| `pnpm run lint` (after `pnpm run db:generate` in this worktree) | 0 | pass |
| `pnpm run build` | 0 | pass |
| live HCI read collect | — | **NOT_RUN**. not_run ≠ PASS |

## Explicit no

No live HCI/Janus GET succeeded. No host invented. No `field_accepted`. No E14. `#105` / `#95` / `#96` stay open.

## Live read-only probe attempt (2026-12-15 KST / `2026-12-14T15:50Z`)

Executed under explicit PM read-only authorization (`SANGFOR_ALLOW_REAL_EXECUTION` unset, `mutationDispatchCount: 0`, local `.env` `SANGFOR_HCI_*` locator read in-memory only; zero secret values or host addresses logged).

| Check | Observed result |
| --- | --- |
| TCP reachability from `jm-omachy` (`.env` `SANGFOR_HCI_IDENTITY_URL` `:4430`, `SANGFOR_IAG_URL` `:443`, `SANGFOR_CC_URL` `:443`, `SANGFOR_EPP_URL` `:443`) | `UNREACHABLE` (`TimeoutError: timed out` on all 4 endpoints) |
| TCP reachability from `blro01` (same 4 `.env` endpoints) | `UNREACHABLE` (`TimeoutError` on all 4 endpoints) |
| Real `KeystoneV2TokenProvider` + `HciClient` + `collectInventory` read-only probe | `executed: false`, `ok: false`, `errorMessage: CONNECT_TIMEOUT_8S`, `mutationDispatchCount: 0` |
| `.env` Keystone v2 contract shape | `identityPathShape: https://<REDACTED_HOST>:4430/` (`hasKeystoneV2Path: false` — missing `/openstack/identity/v2.0`), `tenantPresent: false` (`SANGFOR_HCI_TENANT` empty) |
| Field acceptance status | `liveRead: not_run` (`UNREACHABLE ≠ PASS`), `field_accepted: false` |

### Remaining prerequisites before a live E12 session can succeed

1. Network/VPN connectivity from `jm-omachy` or `blro01` to the authorized read-only Sangfor HCI/SCP target (current `.env` endpoints time out on TCP from both hosts).
2. Complete Keystone v2 read-only endpoint URL (including `/openstack/identity/v2.0`) and non-empty `SANGFOR_HCI_TENANT` in the private `.env` store (plus sanitized Janus capture if E03B host/network/HA surfaces are required).
3. Structured PM HMAC field-acceptance grant (`SANGFOR_ENGINEER_FIELD_ACCEPTANCE_SECRET`) after a successful live read and guide review.
