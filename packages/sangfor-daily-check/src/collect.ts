import { z } from 'zod';
import { readAlerts } from './alerts.js';
import { readLicenses } from './licenses.js';
import { reason, type Device, type DeviceCheck, type Reader, type SurfaceStatus } from './model.js';

const amount = z.number().int().nonnegative();
const usage = z.object({ used: amount, total: amount.positive() })
  .transform(({ used, total }) => Math.round(1000 * used / total) / 10);
const cluster = z.object({
  hosts: amount, offlines: amount, vms: amount, runvm: amount, mem_status: usage, disk_status: usage,
}).transform(s => ({
  nodes: s.hosts, offlineNodes: s.offlines, vms: s.vms, runningVms: s.runvm,
  memoryUsedPct: s.mem_status, diskUsedPct: s.disk_status,
}));
const version = z.object({ version: z.string().min(1) });

async function read<T>(load: () => Promise<unknown>, parse: (raw: unknown) => T):
Promise<{ value: T | null; surface: SurfaceStatus }> {
  try {
    return { value: parse(await load()), surface: { status: 'complete' } };
  } catch (error) { // no-excuse-ok: catch — convert reader failures to safe record data
    return { value: null, surface: { status: 'failed', reason: reason(error) } };
  }
}

export function notChecked(device: Device, failure: string, now: Date): DeviceCheck {
  const failed: SurfaceStatus = { status: 'failed', reason: failure };
  return {
    deviceId: device.id, name: device.name, product: 'HCI', checkedAt: now.toISOString(),
    outcome: 'not_checked', failure, version: null, passwordRemainDays: null,
    surfaces: { alerts: failed, alertTargets: failed, licenses: failed, cluster: failed },
    alerts: [], licenses: [], cluster: null,
  };
}

export async function collectHci(reader: Reader, device: Device, now: Date, timeZone: string): Promise<DeviceCheck> {
  const open = await readAlerts(reader, now);
  const licenses = await read(() => reader.read('licenses'), raw => readLicenses(raw, now, timeZone));
  const status = await read(() => reader.read('clusterStatus'), raw => cluster.parse(raw));
  const release = await read(() => reader.read('version'), raw => version.parse(raw).version);
  const surfaces: DeviceCheck['surfaces'] = {
    ...open.surfaces, licenses: licenses.surface,
    cluster: status.value && release.surface.status !== 'complete'
      ? { status: 'partial', reason: `버전: ${release.surface.reason}` } : status.surface,
  };
  return {
    deviceId: device.id, name: device.name, product: 'HCI', checkedAt: now.toISOString(),
    version: release.value, passwordRemainDays: reader.passwordRemainDays, failure: null,
    outcome: Object.values(surfaces).every(s => s.status === 'complete') ? 'checked' : 'partial',
    surfaces, alerts: open.alerts, licenses: licenses.value ?? [], cluster: status.value,
  };
}
