import { checkVersionRequirement, loadFirmwareTruthRecords } from './index.js';
import { PRODUCTS } from '../../shared/src/product-catalog.js';

/** Numeric thresholds do not resolve a disputed firmware identity. */
export function adviseVersion(device: string, currentVersion: string) {
  const version = currentVersion.trim();
  const check = checkVersionRequirement(device, version);
  if (!check) return null;
  const key = check.device.toLowerCase();
  const product = PRODUCTS.find(p => [p.name, p.code, ...p.aliases].some(name => name.toLowerCase() === key));
  const conflicts = loadFirmwareTruthRecords().filter(r =>
    r.vendor === 'SANGFOR' && r.adapterProduct === product?.code && r.status === 'conflict'
    && r.versionRaw.toLowerCase() === version.toLowerCase());
  if (conflicts.length) {
    return {
      ...check, status: 'conflict', meetsMin: null, atRecommended: null,
      evidenceRefs: conflicts.map(r => r.id),
      advice: '펌웨어 식별 근거 충돌: 장비의 전체 빌드 및 패치 수준을 독립적으로 재확인하세요.',
    };
  }
  if (!/^\d+(?:\.\d+)+(?:_?R\d+)?$/i.test(version)) {
    return { ...check, status: 'unverified', meetsMin: null, atRecommended: null,
      advice: '버전 표기 또는 패치 수준 확인 필요: 숫자만으로 호환성을 판정하지 않습니다.' };
  }
  return { ...check, status: 'numeric_only' };
}
