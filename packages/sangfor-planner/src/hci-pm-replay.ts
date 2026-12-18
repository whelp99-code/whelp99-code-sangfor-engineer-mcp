import { buildHciCollectionSnapshot } from '@sangfor/config-state';
import { collectInventory, type InventoryClient } from '@sangfor/hci-client';
import { arithmeticOf, buildPmChecks, inventoryStrings, linkCounts, type HciPmCheck, type HciPmMetrics } from './hci-pm-analyze.js';
import { readHciPmSnapshotFile } from './hci-pm-read.js';
import {
  HCI_PM_FRESH_WITHIN_SEC,
  HCI_PM_TRUST,
  hciPmSnapshotSchema,
  safeTargetId,
  snapshotHasSecret,
  textHasSecretMarker,
  type HciPmHost,
  type HciPmSnapshot,
} from './hci-pm-schema.js';

export type HciPmReason = 'fresh' | 'partial' | 'stale' | 'wrong-target' | 'conflict' | 'malformed' | 'untrusted' | 'secret' | 'no-dispatch';

export type HciPmReport = {
  readonly targetId: string;
  readonly disposition: 'review' | 'withheld';
  readonly reason: HciPmReason;
  readonly pass: false;
  readonly actions: readonly [];
  readonly inventory: { readonly nodes: string; readonly vms: string } | null;
  readonly checks?: readonly HciPmCheck[];
  readonly physicalLinks?: number | null;
  readonly collectedAt?: string;
  readonly observations?: {
    readonly environment: 'fixture';
    readonly servers: { readonly surface: 'GET /servers'; readonly vmCount: number; readonly sourceKind: 'provided' };
    readonly display: HciPmSnapshot['providedDisplay'];
  };
  readonly vlanChildren?: number;
  readonly homePercent?: number;
  readonly virtualPercent?: number;
  readonly mergedAlerts?: number;
  readonly liveProof: false;
  readonly fieldAccepted: false;
  readonly approvalGranted: false;
  readonly sourceKind: 'provided';
  readonly mutationDispatchCount: 0;
  readonly expectedHostCount?: number;
  readonly expectedVmCount?: number;
  readonly conflict?: { readonly computed: number; readonly displayed: number };
};

const CLOSED = {
  pass: false as const,
  actions: [] as const,
  liveProof: false as const,
  fieldAccepted: false as const,
  approvalGranted: false as const,
  sourceKind: 'provided' as const,
  mutationDispatchCount: 0 as const,
};

function withheld(targetId: string, reason: Exclude<HciPmReason, 'fresh'>, extra: Pick<HciPmReport, 'expectedHostCount' | 'expectedVmCount' | 'conflict'> = {}): HciPmReport {
  return {
    targetId: safeTargetId(targetId),
    disposition: 'withheld',
    reason,
    inventory: null,
    ...CLOSED,
    ...extra,
  };
}

function vmRecords(hosts: readonly HciPmHost[]): { id: string; hostId: string; power: HciPmHost['vms'][number]['power'] }[] {
  return hosts.flatMap((host) => host.vms.map((vm) => ({
    id: vm.id,
    hostId: host.id,
    power: vm.power,
  })));
}

async function providedVmCount(snapshot: HciPmSnapshot): Promise<number | null> {
  const rows = vmRecords(snapshot.hosts);
  const client: InventoryClient = {
    async request(service, path, init) {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method !== 'GET' || service !== 'compute' || path !== '/servers') {
        throw new Error('FIXTURE_SURFACE_REFUSED');
      }
      return { status: 200, json: { servers: rows }, text: '' };
    },
  };
  const inventory = await collectInventory(client, {
    collectedAt: snapshot.collectedAt,
    request: { surfaces: ['servers'] },
  });
  if (inventory.mutationDispatchCount !== 0) return null;
  if (inventory.readRequests.length !== 1 || inventory.readRequests.some((read) =>
    read.method !== 'GET' || read.service !== 'compute' || read.path !== '/servers')) return null;
  if (inventory.collection.servers.status !== 'complete') return null;
  if (inventory.servers.length !== rows.length) return null;
  const bound = buildHciCollectionSnapshot(inventory, {
    caseId: snapshot.targetId,
    projectId: 'hci-pm-replay',
    environmentKind: 'fixture',
    originalPresent: false,
  });
  if (bound.environmentKind !== 'fixture' || bound.mutationDispatchCount !== 0 || bound.guideReadyGranted !== false) return null;
  const observation = bound.observations.find((item) => item.id === 'obs-servers');
  const observedCount = observation?.value.presence === 'known' && observation.value.data.kind === 'integer'
    ? observation.value.data.integer
    : null;
  if (observation?.sourceKind !== 'provided' || observation.collectionStatus !== 'complete' || observedCount !== rows.length) {
    return null;
  }
  return observedCount;
}

export async function reviewHciReplay(targetId: string, directory: string | undefined): Promise<HciPmReport> {
  if (directory === undefined) return withheld(targetId, 'no-dispatch');
  if (typeof directory !== 'string') return withheld(targetId, 'untrusted');
  const file = readHciPmSnapshotFile(directory);
  if (!file.ok) return withheld(targetId, file.reason);
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch {
    return withheld(targetId, 'malformed');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return withheld(targetId, 'malformed');
  if (snapshotHasSecret(parsed) || textHasSecretMarker(targetId)) return withheld(targetId, 'secret');
  const snapshotResult = hciPmSnapshotSchema.safeParse(parsed);
  if (!snapshotResult.success) return withheld(targetId, 'malformed');
  const snapshot = snapshotResult.data;
  if (snapshot.trust !== HCI_PM_TRUST) return withheld(targetId, 'untrusted');
  if (snapshot.targetId !== targetId) return withheld(targetId, 'wrong-target');
  const ageSec = (Date.now() - Date.parse(snapshot.collectedAt)) / 1000;
  if (!Number.isFinite(ageSec) || ageSec < 0 || ageSec > HCI_PM_FRESH_WITHIN_SEC) return withheld(targetId, 'stale');
  const vmTotal = await providedVmCount(snapshot);
  if (vmTotal === null) return withheld(targetId, 'malformed');
  const hosts = snapshot.hosts;
  if (hosts.length !== snapshot.expectedHostCount || vmTotal !== snapshot.expectedVmCount ||
      hosts.some(host => host.vms.some(vm => vm.power === 'unknown'))) {
    return withheld(targetId, 'partial', {
      expectedHostCount: snapshot.expectedHostCount,
      expectedVmCount: snapshot.expectedVmCount,
    });
  }
  const arithmetic = arithmeticOf(snapshot);
  if (!arithmetic) return withheld(targetId, 'malformed');
  if (snapshot.providedDisplay.displayedPercent !== arithmetic.virtualPercent) {
    return withheld(targetId, 'conflict', {
      conflict: { computed: arithmetic.virtualPercent, displayed: snapshot.providedDisplay.displayedPercent },
    });
  }
  const links = linkCounts(hosts);
  const metrics: HciPmMetrics = {
    physicalLinks: links.physicalLinks,
    vlanChildren: links.vlanChildren,
    homePercent: arithmetic.homePercent,
    virtualPercent: arithmetic.virtualPercent,
    mergedAlerts: arithmetic.mergedAlerts,
  };
  const inventory = inventoryStrings(hosts, snapshot.expectedHostCount, vmTotal);
  return {
    targetId: snapshot.targetId,
    disposition: 'review',
    reason: 'fresh',
    collectedAt: snapshot.collectedAt,
    observations: {
      environment: 'fixture',
      servers: { surface: 'GET /servers', vmCount: vmTotal, sourceKind: 'provided' },
      display: snapshot.providedDisplay,
    },
    inventory: { nodes: inventory.nodes, vms: inventory.vms },
    checks: buildPmChecks(snapshot, hosts, metrics, vmTotal),
    ...metrics,
    ...CLOSED,
  };
}
