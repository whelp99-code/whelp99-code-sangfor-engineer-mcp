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

1. Network/VPN connectivity from `jm-omachy` or `blro01` to the authorized read-only Sangfor HCI/SCP OpenAPI target.
2. Complete Keystone v2 read-only endpoint URL (including `/openstack/identity/v2.0`) and non-empty `SANGFOR_HCI_TENANT` in the private `.env` store (plus sanitized Janus capture if E03B host/network/HA surfaces are required).
3. Structured PM HMAC field-acceptance grant (`SANGFOR_ENGINEER_FIELD_ACCEPTANCE_SECRET`) after a successful live read and guide review.

## Read-only lab HCI probe attempt (2026-12-20 KST)

Executed under explicit owner read-only authorization (`SANGFOR_ALLOW_REAL_EXECUTION` unset, `mutationDispatchCount: 0`, zero host addresses or secret values logged or committed).

| Check | Observed result |
| --- | --- |
| TCP reachability from `jm-omachy` to authorized `<REDACTED_LAB_HOST>` | `:443` `OPEN`, `:80` `OPEN`, `:4430` `TIMEOUT`, `:8443` `TIMEOUT` |
| Read-only HTTPS `GET /` and `GET /login` on `<REDACTED_LAB_HOST>:443` | `GET /` → `302 ./login`; `GET /login` → `200` (`title: Login` — HCI WebUI console surface) |
| Read-only OpenAPI / Keystone v2 probe (`GET /openstack/identity/v2.0`, `POST /openstack/identity/v2.0/tokens`, `GET /janus/20180725/hosts`, `GET /api/v1/system/version`) | `401 text/html` on all four paths (WebUI console host does not expose an unauthenticated Keystone v2 JSON endpoint; consistent with the 2026-07-02 note that the HCI WebUI host is separate from the SCP OpenAPI host) |
| Local private `.env` shape | `SANGFOR_HCI_IDENTITY_URL` lacks `/openstack/identity/v2.0`, `SANGFOR_HCI_TENANT` is empty, `SANGFOR_HCI_USER` / `SANGFOR_HCI_PASSWORD` are set |
| Field acceptance status | `liveRead: not_run` (`HTTP_401_WEBUI_NOT_KEYSTONE ≠ PASS`), `field_accepted: false` |

### Authenticated read-only HCI VMP backend check (2026-12-20 KST, follow-up)

Executed under explicit owner read-only authorization (`SANGFOR_ALLOW_REAL_EXECUTION` unset, `mutationDispatchCount: 0`, zero write endpoints called, zero IP addresses / MAC addresses / credentials / internal VM hostnames committed).

| Check | Observed result |
| --- | --- |
| Read-only VMP authentication (`GET /login` → `GET /vapi/json/access/secret` → `POST /vapi/extjs/access/ticket`) on `<REDACTED_LAB_HCI_HOST>:443` | Local `.env` `SANGFOR_HCI_PASSWORD` returned auth failure (stale); owner-supplied current read-only credentials succeeded (`200`, `success: 1`, session held in-memory only) |
| Cluster firmware & nodes (`/vapi/json/nodes/*/status`, `/vapi/json/cluster/status`, `/vapi/json/cluster/cluster_ip`) | `Hyper-Converged Infrastructure 6.11.1_R1 Build20251023`; 3/3 nodes online (`offlines: 0`, 192 vCPUs, 768 GiB RAM total, ~32.6% used); dedicated cluster VIP `<REDACTED_LAB_VIP>` present |
| Datastores (`/vapi/json/cluster/resources`, `/vapi/json/nodes/*/status`) | 3 local datastores active (0.53 TiB each), 1 shared NFS virtual datastore active (10.11 TiB total, 7.43 TiB available, ~26.5% used), 1 FC datastore offline (`status: 0`) |
| VM inventory & SCP presence (`/vapi/extjs/cluster/vms`, `/vapi/json/cluster/vm/*/config`) | 6 VMs total (3 running: 2 × Ubuntu 26.04 LTS, 1 × Windows 11; 3 stopped: 1 × migration tool VM, 2 × Windows VMs). **0 Sangfor SCP appliance VMs** exist on this cluster |
| Suspected SCP endpoint (`<REDACTED_LAB_VM_HOST>:4430`) verification | Confirmed via VMP VM NIC config and L2 neighbor table to be one of the running Ubuntu 26.04 LTS guest VMs (not an SCP appliance). Only TCP `:22` (`OpenSSH_10.2p1 Ubuntu`) is open; `:4430` and 20 other HTTP/HTTPS/Keystone ports return immediate `ECONNREFUSED` |
| Authenticated OpenAPI / Keystone / Janus probe on `<REDACTED_LAB_HCI_HOST>:443` and `<REDACTED_LAB_VIP>:443` | `GET /openstack/identity/v2.0` and `GET /janus/20180725/hosts` return `404 Not Found` on both node and VIP; TCP `:4430` times out on all 3 HCI nodes and the cluster VIP |
| Active cluster alerts (`/vapi/json/cluster/summary`) | `critical: 11`, `normal: 5` (including `auto_negotiation_rate` 10000 → 1000 Mb/s downshift alerts on `eth0` and `eth0.200`, plus offline FC datastore) |
| Field acceptance status | `liveRead: not_run` (`SCP_ABSENT_VMP_ONLY ≠ E12_OPENAPI_PASS`), `field_accepted: false`, `mutationDispatchCount: 0` |

Next requirement for live E12 OpenAPI collect on this lab environment: deploy and configure a compatible Sangfor SCP (`6.11.1`) appliance (or point to an authorized SCP OpenAPI host where `/openstack/identity/v2.0/tokens` serves Keystone v2 JSON `200` and `/janus/20180725/...` responds), update the private `.env` store, and rerun strictly read-only `collectInventory` with `SANGFOR_ALLOW_REAL_EXECUTION` unset.
