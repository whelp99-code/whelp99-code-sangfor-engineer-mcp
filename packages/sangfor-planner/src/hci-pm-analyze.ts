import type { HciPmHost, HciPmSnapshot } from './hci-pm-schema.js';
import { textHasSecretMarker } from './hci-pm-schema.js';

export type HciPmCheck = {
  readonly id: string;
  readonly status: 'consistent' | 'fault' | 'risk' | 'pending' | 'recommendation' | 'unknown' | 'merged' | 'reported';
  readonly detail: string;
  readonly refs: readonly string[];
};

export type HciPmMetrics = {
  readonly physicalLinks: number | null;
  readonly vlanChildren: number;
  readonly homePercent: number;
  readonly virtualPercent: number;
  readonly mergedAlerts: number;
};

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;

function refs(...ids: string[]): string[] {
  return ids.filter((id) => ID_PATTERN.test(id) && !textHasSecretMarker(id));
}

function vmPhysical(nic: HciPmHost['nics'][number]): boolean {
  return nic.kind === 'physical' && nic.role === 'vm';
}

export function halfUpPercent(part: number, whole: number): number | null {
  if (!(whole > 0) || !Number.isFinite(part) || !Number.isFinite(whole) || part < 0 || part > whole) return null;
  // Scale the displayed decimal values to integers before comparing half-percent ties.
  const decimal = (value: number) => {
    const [digits, exponent] = value.toExponential().split('e');
    const coefficient = digits.replace('.', '');
    return { units: BigInt(coefficient), scale: coefficient.length - 1 - Number(exponent) };
  };
  const a = decimal(part);
  const b = decimal(whole);
  const scale = Math.max(a.scale, b.scale);
  const used = a.units * 10n ** BigInt(scale - a.scale);
  const total = b.units * 10n ** BigInt(scale - b.scale);
  return Number((200n * used + total) / (2n * total));
}

export function arithmeticOf(snapshot: HciPmSnapshot): { homePercent: number; virtualPercent: number; mergedAlerts: number } | null {
  const [homeWhole, homeUsed] = snapshot.providedDisplay.homeTB;
  const [virtualWhole, virtualUsed, virtualRest] = snapshot.providedDisplay.virtualTB;
  if (homeUsed > homeWhole || virtualUsed > virtualWhole || virtualRest > virtualWhole) return null;
  // Three independently rounded hundredths can differ by at most 0.015 TB.
  if (Math.abs(virtualUsed + virtualRest - virtualWhole) > 0.015) return null;
  const homePercent = halfUpPercent(homeUsed, homeWhole);
  const virtualPercent = halfUpPercent(virtualUsed, virtualWhole);
  if (homePercent === null || virtualPercent === null) return null;
  const alerts = snapshot.providedDisplay.alerts;
  const severity = alerts.critical + alerts.medium;
  const kinds = alerts.power + alerts.speed + alerts.FC + alerts.storageBandwidth + alerts.license + alerts.overdue;
  if (!Number.isSafeInteger(kinds) || severity !== kinds) return null;
  return { homePercent, virtualPercent, mergedAlerts: severity };
}

function rateDropParents(host: HciPmHost) {
  return host.nics.filter((nic) => vmPhysical(nic)
    && nic.maxMbps !== undefined
    && nic.negotiatedMbps < nic.maxMbps);
}

function matchedVlans(host: HciPmHost) {
  const parents = new Set(host.nics.filter(vmPhysical).map((nic) => nic.id));
  return host.nics.filter((nic) => nic.kind === 'vlan' && nic.parent !== undefined && parents.has(nic.parent));
}

export function linkCounts(hosts: readonly HciPmHost[]) {
  const vmNics = hosts.flatMap(host => host.nics.filter(vmPhysical));
  const rateDrop = hosts.flatMap(rateDropParents);
  const vlans = hosts.flatMap(matchedVlans);
  return {
    physicalLinks: !vmNics.length || vmNics.some(nic => nic.maxMbps === undefined) ? null : rateDrop.length,
    vlanChildren: vlans.length,
    rateDropIds: rateDrop.map((nic) => nic.id),
    vlanIds: vlans.map((nic) => nic.id),
    parentIds: vlans.flatMap((nic) => nic.parent ? [nic.parent] : []),
  };
}

export function inventoryStrings(
  hosts: readonly HciPmHost[],
  expectedHostCount: number,
  vmTotal: number,
): { nodes: string; vms: string; online: number; vmCount: number; poweredOn: number } {
  const online = hosts.filter((host) => host.online).length;
  const poweredOn = hosts.flatMap((host) => host.vms).filter((vm) => vm.power === 'on').length;
  return {
    nodes: `${online}/${expectedHostCount}`,
    vms: `${vmTotal}/${poweredOn}`,
    online,
    vmCount: vmTotal,
    poweredOn,
  };
}

function countLabel(label: string, present: number, absent: number): string {
  return present + absent === 0 ? `${label}은 증거에 없습니다.` : `${label} ${present}건, 아님 ${absent}건입니다.`;
}

export function buildPmChecks(
  snapshot: HciPmSnapshot,
  hosts: readonly HciPmHost[],
  metrics: HciPmMetrics,
  vmTotal: number,
): HciPmCheck[] {
  const inventory = inventoryStrings(hosts, snapshot.expectedHostCount, vmTotal);
  const links = linkCounts(hosts);
  const rateDrop = hosts.flatMap(rateDropParents);
  const mgmtSlow = hosts.filter((host) => host.mgmt.mbps === 100);
  const storageNics = hosts.flatMap((host) => host.nics.filter((nic) => nic.kind === 'physical' && nic.role === 'storage'));
  const offline = snapshot.storage.datastores.filter((datastore) => datastore.state === 'offline');
  const unknownStorage = snapshot.storage.datastores.filter(datastore => datastore.state === 'unknown');
  const fcOffline = offline.filter((datastore) => datastore.type === 'FC');
  const missingType = offline.filter((datastore) => datastore.type === undefined);
  const disconnectedZeros = offline.filter((datastore) => datastore.bytesWhileDisconnected && datastore.bytes === 0 && datastore.vmCount === 0);
  const disks = hosts.filter((host) => host.systemDisk === 'normal');
  const singlePsu = hosts.filter((host) => host.psuAvailable <= 1 || host.psuAvailable < host.psuSlots);
  const bmcMissing = singlePsu.filter((host) => host.bmc === null);
  const recommend = snapshot.storage.applianceRecommendMbps;
  const belowRecommend = storageNics.filter((nic) => nic.negotiatedMbps < recommend);
  const [homeTotal, homeUsed] = snapshot.providedDisplay.homeTB;
  const [virtualTotal, virtualUsed, virtualRest] = snapshot.providedDisplay.virtualTB;
  const alerts = snapshot.providedDisplay.alerts;
  const dedicatedKnown = storageNics.filter((nic) => nic.dedicated !== undefined);
  const aggregationKnown = storageNics.filter((nic) => nic.aggregation !== undefined);
  const mtuKnown = storageNics.filter((nic) => nic.mtu !== undefined);
  const measuredRates = rateDrop.map((nic) => `${nic.negotiatedMbps}/${nic.maxMbps}Mbps`).join(', ');
  const storageRates = storageNics.map((nic) => `${nic.negotiatedMbps}Mbps`).join(', ');

  const powerDetail = singlePsu.length === 0
    ? '사용 가능 모듈 수만으로 독립 전원 경로를 확인할 수 없습니다.'
    : `전원 이중화 위험 노드 ${singlePsu.length}대(사용 가능/슬롯: ${singlePsu.map(host => `${host.psuAvailable}/${host.psuSlots}`).join(', ')}). BMC 근거가 없는 ${bmcMissing.length}대는 BMC 이벤트와 PDU·전원 경로를 독립 대조하세요. 모듈 고장은 미확정입니다.`;

  const mgmtDetail = `관리 링크는 별도입니다(${hosts.map(host => host.mgmt.mbps).join(', ')} Mbps).`;
  const nicDetail = links.physicalLinks === null
    ? rateDrop.length
      ? `최대치보다 낮은 VM 물리 포트 최소 ${rateDrop.length}개 (협상/최대: ${measuredRates}). 일부 최대 속도가 없어 전체 건수는 미확인입니다. ${mgmtDetail}`
      : `물리 링크 목록 또는 최대 속도가 부족해 속도 저하 건수는 미확인입니다. ${mgmtDetail}`
    : `최대치보다 낮은 VM 물리 포트 ${links.physicalLinks}개${measuredRates ? ` (협상/최대: ${measuredRates})` : ''}. VLAN 자식 ${links.vlanChildren}개는 별도 포트가 아닙니다. 최대치는 설계 요구값이 아니므로 양단과 설계 속도를 대조하세요. 케이블 불량은 미확정입니다. ${mgmtDetail}`;

  const storageDetail = offline.length === 0
    ? '제공 자료에 오프라인으로 보고된 데이터스토어는 없습니다. 전체 가용 여부는 확정할 수 없습니다.'
    : `오프라인 ${offline.length}건 중 연결 단절 시 0바이트·VM 0 표시는 ${disconnectedZeros.length}건으로, 비어 있다는 증거가 아닙니다. 삭제·재연결 금지. 의존 VM·백업을 확인하세요. ${fcOffline.length ? 'FC는 HBA, fabric, multipath와 어레이 표시를 대조하세요.' : ''} ${missingType.length ? '저장소 유형을 먼저 확인하세요.' : ''}`.trim();

  const capability = [
    countLabel('전용', dedicatedKnown.filter((nic) => nic.dedicated === true).length, dedicatedKnown.filter((nic) => nic.dedicated === false).length),
    countLabel('집계', aggregationKnown.filter((nic) => nic.aggregation === true).length, aggregationKnown.filter((nic) => nic.aggregation === false).length),
    mtuKnown.length === 0 ? 'MTU는 증거에 없습니다.' : `MTU 측정값은 ${mtuKnown.map((nic) => String(nic.mtu)).join(', ')} 입니다.`,
  ].join(' ');
  const bandwidthDetail = storageNics.length === 0
    ? '스토리지 역할 링크가 수집되지 않았습니다. 전용, 집계, MTU, 속도를 만들지 않으며 권고를 장애로 보지 않습니다.'
    : `스토리지 링크 ${storageNics.length}건의 측정 속도는 ${storageRates} 입니다. ${capability} 장치 권고 ${recommend}Mbps보다 낮은 건 ${belowRecommend.length}건입니다. 권고는 기대 능력이며 장애가 아닙니다. MTU를 바꾸지 않고 LACP를 켜지 않습니다.`;

  return [
    {
      id: 'inventory',
      status: inventory.online === hosts.length ? 'consistent' : 'fault',
      detail: `노드 온라인/전체 ${inventory.nodes}, VM 전체/전원 켜짐 ${inventory.vms}. 제공 자료 기준이며 현장 검증이 아닙니다.`,
      refs: refs(...hosts.map((host) => host.id)),
    },
    {
      id: 'power',
      status: singlePsu.length > 0 ? 'risk' : 'unknown',
      detail: powerDetail,
      refs: refs(...singlePsu.map((host) => host.id)),
    },
    {
      id: 'nic-rate',
      status: rateDrop.length ? 'risk' : 'unknown',
      detail: nicDetail,
      refs: refs(...links.rateDropIds, ...links.vlanIds, ...links.parentIds, ...mgmtSlow.map((host) => host.mgmt.id)),
    },
    {
      id: 'storage-offline',
      status: offline.length > 0 ? 'pending' : 'unknown',
      detail: unknownStorage.length ? `${storageDetail} 상태 미확인 ${unknownStorage.length}건은 오프라인 가능성을 배제할 수 없습니다.` : storageDetail,
      refs: refs(...[...offline, ...unknownStorage].map(datastore => datastore.id)),
    },
    {
      id: 'vs-bandwidth',
      status: belowRecommend.length > 0 ? 'recommendation' : 'unknown',
      detail: bandwidthDetail,
      refs: refs(...storageNics.map((nic) => nic.id)),
    },
    {
      id: 'display-storage',
      status: 'unknown',
      detail: `화면 표시 TB(단위 기준 미확인), 전체/사용/잔여: 홈 ${homeTotal}/${homeUsed}/${Number((homeTotal - homeUsed).toFixed(2))} (약 ${metrics.homePercent}%), 가상 ${virtualTotal}/${virtualUsed}/${virtualRest} (약 ${metrics.virtualPercent}%). 표시 ${snapshot.providedDisplay.displayedPercent}%는 가상 사용률과 일치합니다. 복제 대안 ${snapshot.providedDisplay.replicaTB.join(', ') || '미확인'}은 별도입니다.`,
      refs: ['providedDisplay.homeTB', 'providedDisplay.virtualTB', 'providedDisplay.replicaTB'],
    },
    {
      id: 'backup',
      status: 'unknown',
      detail: `백업 범위는 ${snapshot.providedDisplay.backupScope} 입니다. 정책 객체 ${snapshot.providedDisplay.backupPolicyObjects}건이고 목록은 없습니다. 정상으로 보지 않습니다.`,
      refs: ['providedDisplay.backupScope'],
    },
    {
      id: 'reservation',
      status: 'unknown',
      detail: `예약 표시 ${snapshot.providedDisplay.reservation.shown}, 사용 ${snapshot.providedDisplay.reservation.used}, 전체 ${snapshot.providedDisplay.reservation.total} 입니다. 정상으로 보지 않습니다.`,
      refs: ['providedDisplay.reservation'],
    },
    {
      id: 'ha',
      status: 'unknown',
      detail: 'HA는 미확인입니다. 장애 시 수용량과 예약 정책을 별도로 확인하세요.',
      refs: [],
    },
    {
      id: 'live-acceptance',
      status: 'unknown',
      detail: '로컬 재생 결과는 현장 인수 근거가 아닙니다.',
      refs: [],
    },
    {
      id: 'alerts',
      status: 'merged',
      detail: `심각 ${alerts.critical}, 중간 ${alerts.medium}, 합 ${metrics.mergedAlerts}. 종류 전원 ${alerts.power}, 속도 ${alerts.speed}, FC ${alerts.FC}, 스토리지대역 ${alerts.storageBandwidth}, 라이선스 ${alerts.license}, 기한 ${alerts.overdue}. 교차표는 알 수 없습니다.`,
      refs: [],
    },
    {
      id: 'system-disk',
      status: hosts.some(host => host.systemDisk === 'failed') ? 'fault' : disks.length === hosts.length ? 'reported' : 'unknown',
      detail: disks.length === hosts.length && hosts.length > 0
        ? `시스템 디스크 ${disks.length}건이 normal로 보고되었습니다. 클러스터 합격이 아닙니다.`
        : `정상 표시 ${disks.length}대, 실패 표시 ${hosts.filter(host => host.systemDisk === 'failed').length}대입니다. 노드별 상태와 이벤트를 대조하세요.`,
      refs: refs(...hosts.map((host) => host.id)),
    },
  ];
}
