import { z } from 'zod';

const safeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u);
const nonnegative = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const mbps = z.number().int().nonnegative().max(1_000_000);
const count = z.number().int().nonnegative().safe();

export const hciPmNicSchema = z.object({
  id: safeId,
  kind: z.enum(['physical', 'vlan']),
  role: z.enum(['vm', 'storage', 'mgmt']).optional(),
  parent: safeId.optional(),
  maxMbps: mbps.optional(),
  negotiatedMbps: mbps,
  dedicated: z.boolean().optional(),
  aggregation: z.boolean().optional(),
  mtu: z.number().int().min(68).max(9000).optional(),
}).strict();

export const hciPmHostSchema = z.object({
  id: safeId,
  online: z.boolean(),
  psuAvailable: z.number().int().nonnegative().max(64),
  psuSlots: z.number().int().positive().max(64),
  bmc: z.null(),
  systemDisk: z.enum(['normal', 'degraded', 'failed', 'missing', 'unknown']),
  mgmt: z.object({ id: safeId, mbps }).strict(),
  nics: z.array(hciPmNicSchema).max(64),
  vms: z.array(z.object({
    id: safeId,
    power: z.enum(['on', 'off', 'suspended', 'unknown']),
  }).strict()).max(2000),
}).strict();

export const hciPmSnapshotSchema = z.object({
  schema: z.literal(1),
  targetId: safeId,
  trust: z.string().max(64),
  expectedHostCount: z.number().int().positive().max(256),
  expectedVmCount: count.max(100_000),
  collectedAt: z.string().datetime().max(40),
  hosts: z.array(hciPmHostSchema).max(256),
  storage: z.object({
    observedBytes: z.null(),
    unitBase: z.enum(['unknown']),
    applianceRecommendMbps: mbps.positive(),
    datastores: z.array(z.object({
      id: safeId,
      type: z.string().regex(/^[A-Za-z0-9]{1,16}$/u).optional(),
      state: z.enum(['offline', 'online', 'degraded', 'unknown']),
      vmCount: count,
      bytes: count,
      bytesWhileDisconnected: z.boolean(),
    }).strict()).max(256),
  }).strict(),
  providedDisplay: z.object({
    homeTB: z.tuple([nonnegative, nonnegative]),
    virtualTB: z.tuple([nonnegative, nonnegative, nonnegative]),
    displayedPercent: z.number().int().min(0).max(100),
    replicaTB: z.array(nonnegative).max(8),
    backupPolicyObjects: count,
    backupList: z.null(),
    backupScope: z.enum(['displayed']),
    reservation: z.object({
      shown: z.enum(['empty', 'present']),
      used: count,
      total: count,
    }).strict(),
    alerts: z.object({
      critical: count,
      medium: count,
      power: count,
      speed: count,
      FC: count,
      storageBandwidth: count,
      license: count,
      overdue: count,
    }).strict(),
  }).strict(),
  ha: z.null(),
  liveAcceptance: z.null(),
}).strict().superRefine((snapshot, ctx) => {
  const ids = new Set<string>();
  const claim = (id: string, path: (string | number)[]) => {
    if (ids.has(id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate-id', path });
      return;
    }
    ids.add(id);
  };
  const capacity = (used: number, total: number, path: (string | number)[]) => {
    if (used > total) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'capacity', path });
    }
  };
  claim(snapshot.targetId, ['targetId']);
  capacity(snapshot.providedDisplay.homeTB[1], snapshot.providedDisplay.homeTB[0], ['providedDisplay', 'homeTB']);
  capacity(snapshot.providedDisplay.virtualTB[1], snapshot.providedDisplay.virtualTB[0], ['providedDisplay', 'virtualTB']);
  capacity(snapshot.providedDisplay.virtualTB[2], snapshot.providedDisplay.virtualTB[0], ['providedDisplay', 'virtualTB']);
  capacity(snapshot.providedDisplay.reservation.used, snapshot.providedDisplay.reservation.total, ['providedDisplay', 'reservation', 'used']);
  for (const [hostIndex, host] of snapshot.hosts.entries()) {
    claim(host.id, ['hosts', hostIndex, 'id']);
    claim(host.mgmt.id, ['hosts', hostIndex, 'mgmt', 'id']);
    capacity(host.psuAvailable, host.psuSlots, ['hosts', hostIndex, 'psuAvailable']);
    const physical = new Set(host.nics.filter((nic) => nic.kind === 'physical').map((nic) => nic.id));
    for (const [nicIndex, nic] of host.nics.entries()) {
      claim(nic.id, ['hosts', hostIndex, 'nics', nicIndex, 'id']);
      if (nic.kind === 'vlan') {
        if (!nic.parent || !physical.has(nic.parent)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'vlan-parent', path: ['hosts', hostIndex, 'nics', nicIndex, 'parent'] });
        }
      } else if (nic.parent || !nic.role) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'physical-role', path: ['hosts', hostIndex, 'nics', nicIndex] });
      }
      if (nic.maxMbps !== undefined) capacity(nic.negotiatedMbps, nic.maxMbps, ['hosts', hostIndex, 'nics', nicIndex, 'negotiatedMbps']);
    }
    for (const [vmIndex, vm] of host.vms.entries()) {
      claim(vm.id, ['hosts', hostIndex, 'vms', vmIndex, 'id']);
    }
  }
  for (const [dsIndex, datastore] of snapshot.storage.datastores.entries()) {
    claim(datastore.id, ['storage', 'datastores', dsIndex, 'id']);
  }
});

export type HciPmSnapshot = z.infer<typeof hciPmSnapshotSchema>;
export type HciPmHost = z.infer<typeof hciPmHostSchema>;

export const HCI_PM_FRESH_WITHIN_SEC = 900;
export const HCI_PM_TRUST = 'operator-fixture';

const SECRET_KEY = /credential|password|passwd|secret|token|authorization|cookie|session|api[-_]?key|private[-_]?key/iu;

export function textHasSecretMarker(value: string): boolean {
  if (/-----BEGIN [A-Z0-9 ]+-----/u.test(value)) return true;
  if (!SECRET_KEY.test(value)) return false;
  // Allow ordinary identifiers like my-session, while retaining credential
  // fields, assignments, and marker-prefixed payloads such as token-abc.
  if (!/^[a-z0-9_-]+$/iu.test(value)) return true;
  return /credential|password|passwd|authorization|api[-_]?key|private[-_]?key/iu.test(value)
    || /(?:secret|token|cookie|session)[_-].+/iu.test(value)
    || /^(?:secret|token|cookie|session)$/iu.test(value);
}

export function snapshotHasSecret(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (typeof value === 'string') return textHasSecretMarker(value);
  if (Array.isArray(value)) return value.some((item) => snapshotHasSecret(item, depth + 1));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => SECRET_KEY.test(key) || snapshotHasSecret(child, depth + 1));
}

export function safeTargetId(targetId: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(targetId) && !textHasSecretMarker(targetId)
    ? targetId
    : 'refused';
}
