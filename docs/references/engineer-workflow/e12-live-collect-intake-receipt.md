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

### Live read-only SCP 6.11.1 OpenAPI, Janus & HCI SDK GraphQL verification (2026-12-20 KST)

Executed under explicit owner authorization after deploying a lab Sangfor SCP `6.11.1` (`SCP6.11.1-2025-05-21_18:49:43`) appliance VM onto the 3-node lab HCI `6.11.1_R1` cluster, attaching the cluster (`authorize_mode: cluster`, `arch_type: hci_x86`), and creating a public `hci` AZ resource pool. All verification runs kept `SANGFOR_ALLOW_REAL_EXECUTION` and `SANGFOR_ALLOW_PRODUCTION_EXECUTION` unset with `mutationDispatchCount: 0` (no IPs, MACs, credentials, tokens, cookies, serials, or internal VM/cluster names committed).

| Check | Observed result |
| --- | --- |
| Keystone v2 auth (`POST https://<REDACTED_LAB_SCP_HOST>/openstack/identity/v2.0/tokens`) | `HTTP 200` JSON; returns 7-service OpenStack catalog (`identity:keystone`, `image:glance`, `network:neutron`, `compute:nova`, `volumev2:cinderv2`, `metric:gnocchi`, `management:zeus`) |
| `scripts/hci-real-smoke.ts` & `@sangfor/hci-client` `collectInventory` (read-only, `SANGFOR_ALLOW_REAL_EXECUTION` unset) | Executed live (`exit 0`): `servers=6` (`complete`, all 6 existing HCI workload VMs returned via Nova `GET /servers`), `images=0` (`complete` via Glance `GET /v2/images`), `volumes=0` (`volumeServiceAvailable: false`, Cinder `GET /volumes/detail` returned `HTTP 503` `"publicURL endpoint for volumev2 service not found"`). `summarizeHciHealth` honestly returned `verdict: INDETERMINATE` (`healthy: false`; `INDETERMINATE ≠ PASS` verified live) |
| Official SCP `6.11.1` Janus read-only endpoints (`Authorization` header using the `Token` scheme, matching official `SCP6.11.2-api-en.json` `TokenAuth`) | All 9 probed endpoints returned `HTTP 200`: `GET /janus/20180725/system/version` (`SCP6.11.1-2025-05-21_18:49:43`), `GET /janus/20210725/clusters` (`total_size=1`, `status=normal`, `version=6.11.1.R1`), `GET /janus/20180725/azs` (`total_size=1`, `type=hci`), `GET /janus/20240725/hosts` (`total_size=3`), `GET /janus/20180725/hosts` (`total_size=3`), `GET /janus/20180725/hosts/{host_id}/interfaces` (`4` interfaces per host across all 3 hosts), `GET /janus/20180725/images` (`total_size=9`), `GET /janus/20180725/volumes` (`total_size=0`), `GET /janus/20180725/licenses/clusters/{cluster_id}/summary` (`200`) |
| `@sangfor/hci-client` `collectOfficialJanusHostExtras` (explicit code-level `explicit_janus_hosts_capture` grant, read-only) | `report: { status: 'captured', getCount: 1, endpoint: 'GET /janus/20180725/hosts' }`, `extras: []` (`0` extras on this 3-host cluster, honoring the fail-closed single-host / no-cluster-sum rule) |
| Official `Sangfor CLI` (`CLI_6.11.3_Linux`, `SangforAcloudVimAutomationCore`) & HCI `sf_sdk` `:4433` GraphQL gateway (`POST https://<REDACTED_LAB_HCI_HOST>:4433/hci/vt/graphql/query`) | Package inspected (`242` PowerShell cmdlets targeting `/hci/vt/graphql/query` on `:4433`); live read-only GraphQL introspection and inventory query on `:4433` succeeded (`HTTP 200`, `175` Query fields / `337` Mutation fields; live `clusterSummary`, 3/3 `CONNECTED` `hosts`, 7 `vms`, 2 `datastores`, 3 `networks`). Direct `pwsh` cmdlet execution is **NOT_RUN** (`pwsh` not installed locally; Docker socket permission denied) |
| Real-world field findings | (1) Official SCP `6.11.1` Janus requires the `Authorization` header with the `Token` scheme (`TokenAuth`; `X-Auth-Token` alone returns `401`). (2) Fresh SCP `6.11.1` `admin` tenant returns `HTTP 503` on Cinder `volumev2` `/volumes/detail` while `GET /janus/20180725/volumes` returns `HTTP 200` (`total_size=0`). (3) `collectInventory` queries Nova `GET /servers` (summary records without `status`, so `server.status` is `undefined`), whereas raw Nova `GET /servers/detail` includes `status` (`SHUTOFF`/`ACTIVE`; observed, left unchanged in this receipt PR) |
| Field acceptance & write-gate status | Live read-only connectivity/probe completed with `summarizeHciHealth` `verdict: INDETERMINATE` (`collectInventory` Nova/Glance `complete`, Cinder `HTTP 503`; 9 official Janus endpoints `HTTP 200`; `:4433` GraphQL `HTTP 200`; `pwsh` `NOT_RUN`; `mutationDispatchCount: 0`); `field_accepted` stays **`false`** (separate PM HMAC grant via `SANGFOR_ENGINEER_FIELD_ACCEPTANCE_SECRET` is `NOT_RUN`); E14 (`#107`) live write stays **`NOT_RUN`** and OPEN; Program `#90` stays OPEN (`programComplete: false`) |
