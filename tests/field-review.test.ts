import { describe, expect, it } from 'vitest';
import { analyzeProject } from '../packages/sangfor-planner/src/index.js';

const existing = { mode: 'existing', sourceRef: 'first', totalGiB: 40, usedGiB: 11, demandGiB: 9, minimumGiB: 20 };
const analyze = (engineerCase: unknown, product = 'HCI') =>
  analyzeProject({ customerName: 'Example', product, environment: { engineerCase } }).engineerCase;

describe('PM review of supplied HCI evidence', () => {
  it('limits an exact match to the stated capacity requirement', () => {
    expect(analyze(existing)).toMatchObject({
      decision: 'satisfied', headroomGiB: 20, deltaGiB: 0, utilizationPercent: 27.5,
      fieldAccepted: false, liveProof: false, haStatus: 'unknown', approvalGranted: false,
    });
  });
  it('reports a shortfall and its evidence', () => {
    expect(analyze({ ...existing, demandGiB: 18 })).toMatchObject({
      decision: 'change_needed', deltaGiB: -9, action: { evidenceRefs: ['first'] },
    });
  });
  it('distinguishes missing usage from measured zero', () => {
    expect(analyze({ ...existing, usedGiB: undefined })).toMatchObject({ freeGiB: null, decision: 'unresolved' });
    expect(analyze({ ...existing, usedGiB: 0 })?.decision).toBe('satisfied');
  });
  it.each([
    { usedGiB: 41 }, { totalGiB: 0 }, { usedGiB: -1 }, { approved: true }, { fieldAccepted: true },
    { readBack: { sourceRef: 'other', totalGiB: 1, usedGiB: 2 } },
  ])('refuses inconsistent or untrusted inputs: %j', extra => {
    expect(() => analyze({ ...existing, ...extra })).toThrow();
  });
  it.each(['Sangfor HCI', 'Sangfor HCI/SCP', 'aSV', ' aCloud ', 'scp'])('reviews catalogued %s cases', product => {
    expect(analyze(existing, product)).toMatchObject({ decision: 'satisfied', liveProof: false });
  });
  it.each(['other device', 'unknown HCI device', 'NGAF'])('rejects unsupported product %s', product => {
    expect(() => analyze(existing, product)).toThrow('INVALID_HCI_CASE');
  });
  it.each([['first', 20, 'indeterminate'], ['second', 20, 'match'], ['second', 22, 'drift']] as const)(
    'compares %s with usage %i without granting independent device verification', (sourceRef, usedGiB, status) => {
      expect(analyze({ ...existing, readBack: { sourceRef, totalGiB: 40, usedGiB } })).toMatchObject({
        comparison: { status, deviceVerified: false }, fieldAccepted: false, forecast: 'satisfied',
        decision: status === 'match' ? 'satisfied' : 'unresolved',
      });
    });
  it('keeps proposed totals separate from usable resources', () => {
    expect(analyze({ mode: 'new', sourceRef: 'proposal', nodes: 3, coresPerNode: 32, ramGiBPerNode: 128 }))
      .toMatchObject({ rawCores: 96, rawRamGiB: 384, missing: ['haRequested'], sourceKind: 'proposed', officialBom: false });
  });
});
