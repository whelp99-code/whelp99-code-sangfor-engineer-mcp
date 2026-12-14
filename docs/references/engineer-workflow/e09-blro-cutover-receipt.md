# E09A / E09B live BLRO cutover receipt

Secret-free operational receipt for [#102](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/102) (E09A) and [#108](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/108) (E09B) executed on runtime host `blro01` under explicit PM/owner cutover approval (2026-12-15 KST / `2026-12-14T15:45Z–15:50Z`).

This receipt proves live production BLRO schema cutover, live RLS isolation, live operator-console API wiring, and signed backup/scratch-restore verification. It is **not** `field_accepted`, **not** live Sangfor device read/write proof, and **not** Program `#90` completion.

| Field | Value |
| --- | --- |
| units | E09A (`#102`), E09B (`#108`) |
| host | `blro01` (`sangfor-blro-postgres`, `pgvector/pgvector:0.8.1-pg16`, digest `33198da2828a`, `127.0.0.1:55432/blro`) |
| previousRelease | `f630655` (retained untouched at `releases/f630655` + `.bak-f630655` launcher backups for rollback) |
| activatedRelease | `5e18a30` (`5e18a3065b10486ab777ee3fc19f0e7d3d8f7be5`, archive sha256 `92de51e00bda166b5bc2600f502c892e80a668022d9554b33692c5e1d33741e2`) |
| SANGFOR_ALLOW_REAL_EXECUTION | `false` (`SANGFOR_ALLOW_PRODUCTION_EXECUTION=false`, `SANGFOR_ALLOW_REMOTE_WRITE=false`) |
| field_accepted | `false` |
| liveProof (Sangfor device) | `false` |

## 1. Pre-cutover signed backup (61 tables / 127 FKs / 21 migrations)

- Service: `sangfor-backup.service` (signed backup + loopback scratch-restore equality verification)
- Result: `BLRO_BACKUP_PUBLISHED`
- `backupId`: `blro-runtime-20261214154507512`
- `dumpSha256`: `654f4790b0d8f295e49d2eab00abdfb2e51fe3a26fa3887fd72d07cd2451e282`
- `recoveryPoint`: LSN `0/1CF9DE80`, timeline `1`, `tables: 61`

## 2. Live additive migrations applied as `blro_owner`

Applied from `releases/5e18a30` via `pnpm exec prisma migrate deploy`:
1. `20260909010000_engineer_case_aggregate` (`BlroEngineerCase`, `BlroEngineerCaseArtifact`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, `_scope` policies)
2. `20260910090000_engineer_case_composite_ownership` (`t24_tp_*` canonical composite ownership FKs)

Post-migration catalog (`127.0.0.1:55432/blro`):
- Public base tables: **63** (`Blro*`: **45**, including `BlroEngineerCase` and `BlroEngineerCaseArtifact`)
- Foreign keys: **134**
- Applied `_prisma_migrations`: **23** (`Database schema is up to date!`)
- `FORCE ROW LEVEL SECURITY` tables: **41**
- Privileges on `BlroEngineerCase` & `BlroEngineerCaseArtifact`: `blro_owner` (owner, `NOBYPASSRLS`), `blro_app` (`DELETE,INSERT,SELECT,UPDATE`, `NOBYPASSRLS`), `blro_backup` (`SELECT`, `BYPASSRLS`)
- Existing live rows preserved unchanged: `tenants=1` (`jm`), `projects=1` (`sangfor-engineer`), `actors=1` (`blro-service`), `cases=0`, `artifacts=0`

## 3. Live RLS verification (transactional rollback as `blro_app`)

- Command: `pnpm run verify:rls -- --require` against live `127.0.0.1:55432/blro` as `blro_app`
- Output: `BLRO_RLS_ISOLATION_PASS (41 derived tables, 693 exhaustive matrix cells: ... BlroEngineerCase, BlroEngineerCaseArtifact ...)`
- Post-verification row check: `tenants=1, projects=1, actors=1, cases=0, artifacts=0` (0 leftover rows)

## 4. Runtime activation & least-privilege operator-console API wiring

- Switched `current -> releases/5e18a30`, updated `runtime/bin/launch-app.py`, `runtime/bin/backup.mjs`, and `sangfor-backup.service`.
- Granted strictly `{case:read, case:write}` to `blro-service-role` (no approval/admin/mutation permissions).
- Created least-privilege `runtime/config/console.json` (`0600`) with DB/scope keys (`DATABASE_URL`, `SANGFOR_BLRO_AUTHORITY_STORE=postgres`, `SANGFOR_TENANT_ID`, `SANGFOR_PROJECT_ID`, `SANGFOR_ACTOR_ID`, `SANGFOR_ACTOR_TYPE=service`) without authority signing/trust/audit secrets.
- Restarted and verified services:
  - `sangfor-tower.service`: `active`, `/health` `{"ok":true,"state":"running"}`, `/ready` `{"ok":true}` (all 8 checks `ok: true`)
  - `sangfor-bridge.service`: `active`, `/health` `{"status":"ok","bridge":"whelp99-mcp-http-bridge","mcp":"connected","port":3600}`
  - `sangfor-console.service`: `active`, `/` `HTTP 200`
  - Unauthenticated `GET /api/engineer-cases?caseId=nonexistent-probe`: **`HTTP 401`** (fail-closed)
  - Authenticated `GET /api/engineer-cases?caseId=nonexistent-probe`: **`HTTP 404`** (`{"ok":false,"status":"unsaved","code":"NOT_FOUND","durable":"unsaved","approved":false,"resumable":false}`) via live `BlroAuthorityStore` + RLS on live `blro` (0 rows written)

## 5. Post-cutover signed backup & scratch-restore verification (63 tables / 134 FKs)

- Service: `sangfor-backup.service` (running from `releases/5e18a30`)
- Result: `BLRO_BACKUP_PUBLISHED`
- `backupId`: `blro-runtime-20261214154942965`
- `dumpSha256`: `3af665a46c8efb22667a127575f3111f2aa46bc13435bc32728149859a9256ef`
- `recoveryPoint`: LSN `0/1DE16A48`, timeline `1`, `tables: 63`
