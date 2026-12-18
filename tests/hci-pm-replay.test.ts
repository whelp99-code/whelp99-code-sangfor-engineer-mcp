import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { snapshotHasSecret } from '../packages/sangfor-planner/src/hci-pm-schema.js';
import { halfUpPercent } from '../packages/sangfor-planner/src/hci-pm-analyze.js';
import { reviewHciReplay } from '../packages/sangfor-planner/src/hci-pm-replay.js';

import oracle from './fixtures/hci-field-recheck/oracle.json' with { type: 'json' };

const MARKER = 'SYNTH-SECRET-NOT-A-CREDENTIAL';
const staged: string[] = [];

function track(dir: string): string {
  staged.push(dir);
  return dir;
}

function stage(mutate?: (snapshot: typeof oracle.snapshot) => void, raw?: string): string {
  const dir = track(mkdtempSync(join(tmpdir(), 'hci-pm-')));
  const snapshot = structuredClone(oracle.snapshot);
  snapshot.collectedAt = new Date(Date.now() - 60_000).toISOString();
  mutate?.(snapshot);
  const { asOf: _clock, ...payload } = snapshot;
  writeFileSync(join(dir, 'snapshot.json'), raw ?? JSON.stringify(payload), { mode: 0o600 });
  return dir;
}

afterEach(() => {
  for (const dir of staged.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('reviewHciReplay', () => {
  it('still withholds credential fields and embedded values', () => {
    expect(snapshotHasSecret({ accessToken: 'abc' })).toBe(true);
    expect(snapshotHasSecret(['session=abc', 'my-session'])).toBe(true);
    expect(snapshotHasSecret('token-abc')).toBe(true);
    expect(snapshotHasSecret(['my-session', 'cookiejar', 'tokenizer', 'secretary'])).toBe(false);
  });

  it('accepts ordinary slugs and reports known drops even with incomplete maxima', async () => {
    const report = await reviewHciReplay('my-session', stage(snapshot => {
      snapshot.targetId = 'my-session';
      const nic = snapshot.hosts[0].nics.find(item => item.kind === 'physical' && item.role === 'vm')!;
      delete nic.maxMbps;
    }));
    expect(report.disposition).toBe('review');
    expect(report.physicalLinks).toBeNull();
    expect(report.checks?.find(item => item.id === 'nic-rate')).toMatchObject({
      status: 'risk', detail: expect.stringContaining('최소'),
    });
  });

  it('reviews a fresh operator snapshot with computed metrics and no authority', async () => {
    const report = await reviewHciReplay('cluster-a', stage());
    expect(report.disposition).toBe('review');
    expect(report.reason).toBe('fresh');
    expect(report.pass).toBe(false);
    expect(report.actions).toEqual([]);
    expect(report.liveProof).toBe(false);
    expect(report.fieldAccepted).toBe(false);
    expect(report.approvalGranted).toBe(false);
    expect(report.sourceKind).toBe('provided');
    expect(report.mutationDispatchCount).toBe(0);
    expect(report.targetId).toBe('cluster-a');
    expect(report.inventory).toEqual({ nodes: '3/3', vms: '6/3' });
    expect(report.observations?.servers).toEqual({ surface: 'GET /servers', vmCount: 6, sourceKind: 'provided' });
    expect(report.physicalLinks).toBe(2);
    expect(report.vlanChildren).toBe(2);
    expect(report.homePercent).toBe(23);
    expect(report.virtualPercent).toBe(27);
    expect(report.mergedAlerts).toBe(15);
    expect(report).toMatchObject(oracle.contracts.evidence.freshMetrics);
    for (const check of oracle.freshChecks) {
      expect(report.checks?.some((item) => item.id === check.id && item.status === check.status)).toBe(true);
    }
    expect(report.checks?.find((item) => item.id === 'nic-rate')?.refs).toEqual(expect.arrayContaining(['h1-p0', 'h1-p1', 'h1-vlan10', 'h1-mgmt']));
    expect(JSON.stringify(report)).not.toContain(MARKER);
  });

  it('keeps reported disk failure distinct from redundancy risk and unknown backup', async () => {
    const report = await reviewHciReplay('cluster-a', stage(snapshot => {
      snapshot.hosts[0].systemDisk = 'failed';
    }));
    expect(report.checks?.filter(item => item.status === 'fault').map(item => item.id)).toEqual(['system-disk']);
    expect(report.checks?.find(item => item.id === 'power')?.status).toBe('risk');
    expect(report.checks?.find(item => item.id === 'backup')?.status).toBe('unknown');
  });

  it('keeps unknown datastores visible rather than ruling out an outage', async () => {
    const report = await reviewHciReplay('cluster-a', stage(snapshot => {
      snapshot.storage.datastores[0].state = 'unknown';
    }));
    const check = report.checks?.find(item => item.id === 'storage-offline');
    expect(check?.refs).toContain(oracle.snapshot.storage.datastores[0].id);
    expect(check?.detail).toMatch(/미확인\s*1건/);
  });

  it('computes link and storage percents instead of pinning the sample', async () => {
    const dir = stage((snapshot) => {
      snapshot.hosts[1].nics.push({ id: 'h2-p0', kind: 'physical', role: 'vm', maxMbps: 10000, negotiatedMbps: 1000 });
      snapshot.providedDisplay.homeTB = [10, 5];
      snapshot.providedDisplay.replicaTB = [9, 1];
    });
    const report = await reviewHciReplay('cluster-a', dir);
    expect(report.disposition).toBe('review');
    expect(report.physicalLinks).toBe(3);
    expect(report.vlanChildren).toBe(2);
    expect(report.homePercent).toBe(50);
    expect(report.virtualPercent).toBe(27);
  });

  it('withholds a short host list without filling zeros or claiming the full inventory', async () => {
    const report = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.hosts = snapshot.hosts.slice(0, 1);
    }));
    expect(report).toMatchObject({
      disposition: 'withheld',
      reason: 'partial',
      inventory: null,
      pass: false,
      actions: [],
      expectedHostCount: 3,
      expectedVmCount: 6,
      liveProof: false,
      fieldAccepted: false,
      approvalGranted: false,
      mutationDispatchCount: 0,
    });
    expect(report.checks).toBeUndefined();
    expect(report.virtualPercent).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain('3/3');
  });

  it('withholds stale, wrong-target, conflict, malformed, untrusted, secret, and unset directory', async () => {
    const stale = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.collectedAt = new Date(Date.now() - (oracle.contracts.evidence.freshWithinSec + 60) * 1000).toISOString();
    }));
    const wrong = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.targetId = 'cluster-b';
    }));
    const conflict = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.providedDisplay.displayedPercent = 99;
    }));
    const malformed = await reviewHciReplay('cluster-a', stage(undefined, '{'));
    const untrusted = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.trust = 'untrusted';
    }));
    const withMarker = await reviewHciReplay('cluster-a', stage((snapshot) => {
      Object.assign(snapshot, { credentials: MARKER });
    }));
    const missing = await reviewHciReplay('cluster-a', undefined);
    expect(stale.reason).toBe('stale');
    expect(wrong.reason).toBe('wrong-target');
    expect(conflict.reason).toBe('conflict');
    expect(conflict.conflict).toEqual({ computed: 27, displayed: 99 });
    expect(malformed.reason).toBe('malformed');
    expect(untrusted.reason).toBe('untrusted');
    expect(withMarker.reason).toBe('secret');
    expect(missing.reason).toBe('no-dispatch');
    for (const report of [stale, wrong, conflict, malformed, untrusted, withMarker, missing]) {
      expect(report.disposition).toBe('withheld');
      expect(report.pass).toBe(false);
      expect(report.actions).toEqual([]);
      expect(report.inventory).toBeNull();
      expect(report.liveProof).toBe(false);
      expect(report.fieldAccepted).toBe(false);
      expect(report.approvalGranted).toBe(false);
      expect(report.mutationDispatchCount).toBe(0);
      expect(report.sourceKind).not.toBe('observed');
      expect(report.checks).toBeUndefined();
      expect(JSON.stringify(report)).not.toContain(MARKER);
      expect(JSON.stringify(report)).not.toContain('cluster-b');
    }
  });

  it('refuses symlink, nonregular, oversized, absent, and non-snapshot files without throwing', async () => {
    const root = track(mkdtempSync(join(tmpdir(), 'hci-pm-path-')));
    const real = join(root, 'real');
    mkdirSync(real);
    writeFileSync(join(real, 'snapshot.json'), '{}');
    const linked = join(root, 'linked');
    symlinkSync(real, linked);
    const fifoDir = join(root, 'fifo');
    mkdirSync(fifoDir);
    execFileSync('mkfifo', [join(fifoDir, 'snapshot.json')]);
    const hugeDir = join(root, 'huge');
    mkdirSync(hugeDir);
    writeFileSync(join(hugeDir, 'snapshot.json'), 'x'.repeat(256 * 1024 + 1));
    const empty = join(root, 'empty');
    mkdirSync(empty);
    const extra = stage();
    writeFileSync(join(extra, 'notes.json'), MARKER);
    const reports = await Promise.all([
      reviewHciReplay('cluster-a', linked),
      reviewHciReplay('cluster-a', fifoDir),
      reviewHciReplay('cluster-a', hugeDir),
      reviewHciReplay('cluster-a', empty),
      reviewHciReplay('cluster-a', 'relative/replay'),
      reviewHciReplay('cluster-a', extra),
    ]);
    expect(reports.slice(0, 5).every((report) => report.reason === 'untrusted' && report.disposition === 'withheld')).toBe(true);
    expect(reports[5].reason).toBe('fresh');
    for (const report of reports) expect(JSON.stringify(report)).not.toContain(MARKER);
  });

  it('withholds duplicate identifiers and broken vlan parents as malformed', async () => {
    const duplicate = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.hosts[1].id = snapshot.hosts[0].id;
    }));
    const broken = await reviewHciReplay('cluster-a', stage((snapshot) => {
      const vlan = snapshot.hosts[0].nics.find((nic) => nic.kind === 'vlan');
      if (vlan) vlan.parent = 'missing-parent';
    }));
    expect(duplicate.reason).toBe('malformed');
    expect(broken.reason).toBe('malformed');
  });

  it('withholds unknown VM power instead of counting it as off', async () => {
    const report = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.hosts[0].vms[0].power = 'unknown';
    }));
    expect(report).toMatchObject({
      disposition: 'withheld',
      reason: 'partial',
      inventory: null,
      pass: false,
      actions: [],
      expectedHostCount: 3,
      expectedVmCount: 6,
    });
    expect(report.checks).toBeUndefined();
    expect(JSON.stringify(report)).not.toContain('6/2');
    expect(JSON.stringify(report)).not.toContain('6/3');
  });

  it('does not invent a rate check when max speed or a NIC field is absent', async () => {
    const missingRate = await reviewHciReplay('cluster-a', stage((snapshot) => {
      for (const host of snapshot.hosts) {
        for (const nic of host.nics) {
          if (nic.kind === 'physical' && nic.role === 'vm') delete nic.maxMbps;
        }
      }
    }));
    expect(missingRate.disposition).toBe('review');
    expect(missingRate.physicalLinks).toBeNull();
    expect(missingRate.checks?.find(item => item.id === 'nic-rate')?.status).toBe('unknown');
    expect(missingRate.vlanChildren).toBe(2);
    expect(missingRate.checks?.find((item) => item.id === 'nic-rate')?.detail).not.toContain('10000');
    const partialNic = await reviewHciReplay('cluster-a', stage((snapshot) => {
      Reflect.deleteProperty(snapshot.hosts[0].nics[0], 'negotiatedMbps');
    }));
    expect(partialNic.reason).toBe('malformed');
    expect(partialNic.inventory).toBeNull();
    expect(partialNic.physicalLinks).toBeUndefined();
  });

  it('rejects unsupported objects, loose time, and capacity that exceeds the total', async () => {
    const ha = await reviewHciReplay('cluster-a', stage((snapshot) => {
      Object.assign(snapshot, { ha: { state: 'on' } });
    }));
    const bmc = await reviewHciReplay('cluster-a', stage((snapshot) => {
      Object.assign(snapshot.hosts[0], { bmc: { address: 'bmc.example' } });
    }));
    const looseTime = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.collectedAt = '2026-12-18';
    }));
    const capacity = await reviewHciReplay('cluster-a', stage((snapshot) => {
      snapshot.providedDisplay.reservation.used = 2;
      snapshot.providedDisplay.reservation.total = 1;
    }));
    for (const report of [ha, bmc, looseTime, capacity]) {
      expect(report.reason).toBe('malformed');
      expect(report.disposition).toBe('withheld');
      expect(report.inventory).toBeNull();
      expect(report.pass).toBe(false);
      expect(report.actions).toEqual([]);
    }
  });
});

it('rounds exact half percentages up without rounding nearby lower values up', () => {
  expect(halfUpPercent(29, 200)).toBe(15);
  expect(halfUpPercent(0.29, 2)).toBe(15);
  expect(halfUpPercent(28.999999999999996, 200)).toBe(14);
});
