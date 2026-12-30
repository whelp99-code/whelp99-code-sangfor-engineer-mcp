import type { DeviceCheck, LicenseItem } from './model.js';

export function due(item: LicenseItem): boolean {
  return [item.daysLeft, item.deviceRemainDays].some(days => days !== null && days <= 30);
}

export function incomplete(d: DeviceCheck): boolean {
  return d.outcome !== 'checked' || Object.values(d.surfaces).some(s => s.status !== 'complete')
    || (d.nodes ?? []).some(n => n.outcome !== 'checked');
}

export function verdictOf(d: DeviceCheck): 'action' | 'attention' | 'clear' | 'unknown' | 'not_checked' {
  const findings = (d.nodes ?? []).flatMap(n => n.findings);
  if (findings.some(f => f.severity === 'action')) return 'action';
  if (d.outcome === 'not_checked') return 'not_checked';
  if (d.alerts.some(a => a.severity === 'critical') || d.cluster?.offlineNodes || d.licenses.some(due))
    return 'action';
  if (incomplete(d)) return 'unknown';
  return d.alerts.length || findings.length ? 'attention' : 'clear';
}

export function comparable(d: DeviceCheck): boolean {
  return d.surfaces.alerts.status === 'complete';
}

export function compareChecks(prev: DeviceCheck | null, cur: DeviceCheck): {
  baseline: 'none' | 'compared'; added: string[]; continuing: string[]; resolved: string[];
} {
  if (!prev || prev.deviceId !== cur.deviceId || !comparable(prev))
    return { baseline: 'none', added: [], continuing: [], resolved: [] };
  const before = new Set(prev.alerts.map(a => a.key));
  const after = new Set(cur.alerts.map(a => a.key));
  return {
    baseline: 'compared',
    added: [...after].filter(k => !before.has(k)),
    continuing: [...after].filter(k => before.has(k)),
    resolved: comparable(cur) ? [...before].filter(k => !after.has(k)) : [],
  };
}
