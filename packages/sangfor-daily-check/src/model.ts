import { z } from 'zod';

export type Device = { readonly id: string; readonly name: string };
export interface Reader {
  readonly passwordRemainDays: number | null;
  read(surface: 'alertsMerged' | 'alertsRaw' | 'licenses' | 'clusterStatus' | 'version',
    page?: { start: number; limit: number }): Promise<unknown>;
}

const text = z.string().min(1);
const quantity = z.number().int().nonnegative();
const days = z.number().int().nullable();
const timestamp = z.string().datetime({ offset: true });
const surface = z.union([
  z.object({ status: z.literal('complete') }).strict(),
  z.object({ status: z.enum(['failed', 'partial']), reason: text }).strict(),
]);
const alert = z.object({
  key: text, alertType: text, title: text, severity: z.enum(['critical', 'warning']),
  objects: z.array(text), nodes: z.array(text), description: z.string(),
  lastSeenAt: timestamp, occurrences24h: quantity.nullable(), count: quantity.nullable(),
}).strict();
const license = z.object({
  name: text, expiresOn: z.string().date().nullable(), deviceRemainDays: days, daysLeft: days,
}).strict();
const cluster = z.object({
  nodes: quantity, offlineNodes: quantity, vms: quantity, runningVms: quantity,
  memoryUsedPct: z.number().finite().nonnegative(), diskUsedPct: z.number().finite().nonnegative(),
}).strict();
const nodeSurface = z.enum(['power', 'memoryEcc', 'smart', 'nic', 'gluster']);
const nodeFinding = z.object({
  surface: nodeSurface, severity: z.enum(['action', 'attention']), title: text, detail: text,
}).strict();
const nodeHealth = z.object({
  nodeId: text, checkedAt: timestamp, outcome: z.enum(['checked', 'partial', 'not_checked']),
  surfaces: z.object({
    power: surface.optional(), memoryEcc: surface.optional(), smart: surface.optional(),
    nic: surface.optional(), gluster: surface.optional(),
  }).strict(),
  findings: z.array(nodeFinding),
}).strict();
const check = z.object({
  deviceId: text, name: text, product: z.literal('HCI'), checkedAt: timestamp,
  version: text.nullable(), outcome: z.enum(['checked', 'partial', 'not_checked']),
  failure: text.nullable(),
  surfaces: z.object({ alerts: surface, alertTargets: surface, licenses: surface, cluster: surface }).strict(),
  alerts: z.array(alert), licenses: z.array(license), cluster: cluster.nullable(), passwordRemainDays: days,
  nodes: z.array(nodeHealth).optional(),
}).strict();
const record = z.object({
  schema: z.literal('sangfor.daily-check.v1'), site: text, startedAt: timestamp, devices: z.array(check),
}).strict();

export type SurfaceStatus = z.infer<typeof surface>;
export type AlertItem = z.infer<typeof alert>;
export type LicenseItem = z.infer<typeof license>;
export type NodeSurface = z.infer<typeof nodeSurface>;
export type NodeFinding = z.infer<typeof nodeFinding>;
export type NodeHealth = z.infer<typeof nodeHealth>;
export type DeviceCheck = z.infer<typeof check>;
export type DailyRecord = z.infer<typeof record>;
export function parseDailyRecord(raw: unknown): DailyRecord {
  return record.parse(raw);
}

// Never persist exception messages: transports may include response bodies.
const fault = z.object({ code: z.enum(['AUTH_REFUSED', 'TLS_UNTRUSTED', 'UNREACHABLE',
  'TIMEOUT', 'FORBIDDEN', 'HTTP_ERROR', 'SCHEMA_CHANGED', 'PLAINTEXT_REFUSED']) });
export function reason(error: unknown): string {
  if (error instanceof z.ZodError) return 'SCHEMA_CHANGED';
  const parsed = fault.safeParse(error);
  return parsed.success ? parsed.data.code : '조회 실패';
}
