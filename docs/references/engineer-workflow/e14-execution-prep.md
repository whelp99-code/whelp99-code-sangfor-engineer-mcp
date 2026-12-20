# E14 execution preparation and verification plan

Secret-free preparation for [#107](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/107). This document is the execution-prep and verification plan only.

It is not a live session, not a device call, not a dispatch, not `field_accepted`, and not Phase B completion. No target is designated here. Do not copy device names, firmware strings from a live box, host addresses, account names, cookies, tokens, or credential values into git, Issues, or this file.

Owner limit for this increment (2026-12-15, still in force): execution preparation and verification-plan confirmation only. Zero device calls. Do not set a real-execution flag. Do not select a target. Do not reuse a past approval. Do not auto-rollback. Do not deploy. Do not promote `field_accepted`.

Related historical issues stay open in scope even when GitHub state is closed: [#47](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/47), [#59](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/59), [#67](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/67), [#71](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/71). One reversible action on one product does not close those issues.

## Current pre-flight facts (not a grant)

Recorded from repository state on `origin/main` `a01b085d9488988e666815e9c216cc9e1ea58b27`. These facts do not authorize a write.

| Gate | Required before any dispatch | State at this prep | If missing |
| --- | --- | --- | --- |
| E02 [#94](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/94) operational confirmation | Exposed values disposed or replaced, and a private-store locator for the session credential, with no value in git | Code sanitization receipt in [`e02-secret-cleanup-receipt.md`](./e02-secret-cleanup-receipt.md); separate 2026-12-20 owner confirmation of rotation/retirement (Git history retained; private store only) recorded in [`e02-owner-ops-confirmation-receipt.md`](./e02-owner-ops-confirmation-receipt.md). | `NOT_RUN` |
| E12 [#105](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/105) `field_accepted` | Live read-only collect, independent value compare, and a structured PM grant on that observation digest. See [`e12-field-session-checklist.md`](./e12-field-session-checklist.md). | `field_accepted` is false. Live collect remains `NOT_RUN`. | `NOT_RUN` |
| E13 [#106](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/106) mock evidence | Mock negative cases merged on `main` and re-run locally before a window. Real-execution flag stays unset. | Mock verification merged as PR [#154](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/pull/154) (`989681e801304dc9026c6e0c27d44b500a8ed972`). That merge is not a live write and not `field_accepted`. | `REFUSED` until mock evidence is re-checked on the commit that would be used |

A missing row is not a pass. `NOT_RUN` is not `field_accepted`.

## PM approval template

Blank on purpose. A developer approval, a past HCI change approval, an E12 read grant, or a filled example is not this approval. The PM fills every field in the private approval channel. Only a secret-free pointer (approval id, time, approver role) may be copied back into a later receipt.

| Field | Value (leave blank until PM) |
| --- | --- |
| device identity (private locator, not pasted here) | |
| firmware | |
| single action (one reversible action id) | |
| exact before value | |
| exact after value | |
| maintenance window (start, end, timezone) | |
| stop conditions | |
| rollback conditions (separate later approval; not automatic) | |
| approver role and time | |
| approval id (no credential material) | |

Stop if any cell is empty, if the action is not the one action named here, or if the window has not started or has ended.

## Dispatch-once and independent read-back

Do not run this section in the prep increment. It is the procedure a later, separately approved window follows. No step below is permission to call a device now.

1. Re-read the approval and the guide revision. If guide, target, before value, or after value drifted since approval, stop. The old approval is void. Do not dispatch.
2. Confirm the real-execution flag is still unset until the PM window explicitly allows the one dispatch. Unset is the default for this prep document.
3. Dispatch the approved action once. A retry, a second product, a second device, or a second action is out of scope.
4. A caller other than the dispatch path performs one read-only read-back. The read-back identity is not the mutation approval. Compare the observed value to the approved before value (pre-check, already recorded) and the approved after value (post-check).
5. 2xx, a click, or an acknowledgement is not completion. Completion is the independent read-back match, and only for the approved action.
6. Do not inject disconnects, lost responses, or failures on a real device. Negative classes come from the E13 mock evidence, not from a live fault injection.
7. Restore, if needed, is a separate approved action. Do not auto-rollback.
8. Capability promotion stays on the existing human approval path. This procedure does not promote evidence by itself.

## Outcome classes

Use one class. Do not collapse them.

| Class | When | Counts as |
| --- | --- | --- |
| `field_accepted` | The approved action and the actual single dispatch are the same action, and the independent read-only read-back matches the approved after value, inside the window, with a session-cleanup receipt. | Pass for that one action only. Not program completion. Not [#47](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/47) / [#59](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/59) / [#67](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/67) / [#71](https://github.com/whelp99-code/whelp99-code-sangfor-engineer-mcp/issues/71). |
| `NOT_RUN` | No target, no PM approval, E02 operational confirmation missing, E12 `field_accepted` missing, window not open, or this prep increment. | Not a pass. Not a failure of the device. |
| `REFUSED` | Approval present but action, target, guide revision, before/after value, or window does not match; mock evidence missing; real-execution flag used outside the named window; or a second dispatch was attempted. | Not a pass. No dispatch if the mismatch is known before the call. |
| uncertain-stop | Dispatch outcome is unknown, read-back disagrees or was not performed, or an unintended change is possible. | Stop. Keep evidence. Human confirms. No automatic retry. No automatic rollback. |

This prep increment's class is `NOT_RUN`.

## Evidence and receipt checklist

A later execution receipt, not this file, must be able to show all of the following without secret values:

- approval id, approver role, and window, with blank template fields filled only in the private channel
- guide revision and digest used at dispatch time
- action id equal to the approved action; dispatch count exactly 1
- before value and after value as approved, and the independent read-back observed value
- read-back actor distinct from the dispatch path
- outcome class from the table above
- E13 mock negative evidence pointer (commit, test command, exit code) reused instead of live fault injection
- session cleanup: temporary access removed, no leftover mutation session
- explicit statement that restore, if any, was a separate approval
- explicit statement that `field_accepted` was not promoted by the prep document

## What this prep increment verified

- Document added and linked. No device API, SSH, or MCP tool against equipment.
- No credential use. No target selection. No deploy. No auto-rollback. No `field_accepted` promotion.
- E13 mock files re-run on this machine against `origin/main` `a01b085d9488988e666815e9c216cc9e1ea58b27` (the same tree as this branch base), with the real-execution flag unset. Node `v22.23.3`. Command: `node node_modules/vitest/vitest.mjs run --config vitest.config.ts tests/hci-apply-machine.test.ts tests/hci-read-back.test.ts tests/non-hci-apply-machine.test.ts tests/non-hci-apply-reliability.test.ts tests/iag-apply-negative-evidence.test.ts tests/engineer-guide-apply-bind.test.ts`. Result: 6 files, 62 tests, exit 0. The package script `pnpm test -- <those files>` did not start under the default Node `v26.8.2` because `engines.node` is `>=22 <25` (`ERR_PNPM_UNSUPPORTED_ENGINE`, exit 1 before Vitest). That engine refusal is not a test failure and not a device call.

Owner and PM inputs still required before any execution: every blank cell in the approval template, a private-store locator for the session credential (E02 rotation confirmed on 2026-12-20), E12 live `field_accepted` on the same guide revision, and a fresh local re-run of the E13 mock negative tests on the commit that would be used.
