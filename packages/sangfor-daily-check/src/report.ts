import { comparable, compareChecks, due, incomplete, verdictOf } from './assessment.js';
import type { AlertItem, DailyRecord, DeviceCheck } from './model.js';
import { verdictOfNode } from './node-health.js';
import { styles } from './styles.js';

const labels = {
  action: '조치 필요', attention: '주의', unknown: '판단 보류',
  clear: '점검한 범위에서 이상 없음', not_checked: '미점검',
};
const renew = '계약 담당자 · 갱신 요청';
const licenseAlerts = ['sn_expire', 'service_expire', 'nfv_key_state', 'third_party_key_state'];
const titles = new Map([
  ['subhealth_one_power_remaining', '전원 모듈 하나만 동작'], ['auto_negotiation_rate', '네트워크 포트 속도 저하'],
  ['storage_offline', '스토리지 연결 끊김'], ['storage_state', '스토리지 상태 이상'],
  ['stretch_nic', '스토리지망 1G 사용'], ['sn_expire', '플랫폼 라이선스 만료 임박'],
  ['service_expire', '서비스 만료 임박'], ['nfv_key_state', 'NFV 라이선스 만료 임박'],
  ['third_party_key_state', '추가 구성 요소 라이선스 만료 임박'],
]);
const failures = new Map([
  ['CREDENTIALS_MISSING', '점검 계정이 설정되지 않음'], ['AUTH_REFUSED', '로그인 거부됨. 계정을 확인하기 전에는 다시 실행하지 마세요'],
  ['TLS_UNTRUSTED', '등록되지 않은 장비 인증서'], ['UNREACHABLE', '장비에 연결할 수 없음'], ['TIMEOUT', '응답 시간 초과'],
  ['FORBIDDEN', '조회 권한 없음'], ['HTTP_ERROR', '장비가 오류를 반환함'], ['SCHEMA_CHANGED', '장비 응답 형식이 달라 해석하지 못함'],
  ['PLAINTEXT_REFUSED', '암호화되지 않은 주소라 접속하지 않음'],
]);
const actions = new Map([
  ['subhealth_one_power_remaining', '현장 담당자 · 현장에서 전원 모듈·AC 입력 확인'],
  ['auto_negotiation_rate', '네트워크 담당자 · 케이블·광모듈·스위치 포트 속도 확인'],
  ['storage_offline', '스토리지 담당자 · 사용 여부 확인 후 FC 경로 점검'],
  ['storage_state', '스토리지 담당자 · 현재 상태 재확인 후 알림 정리'],
  ['stretch_nic', '네트워크 담당자 · 10G 스토리지망 권고'],
]);
const surfaces = {
  alerts: '알림', alertTargets: '발생 대상', licenses: '라이선스', cluster: '클러스터',
  power: '전원', memoryEcc: '메모리 오류', smart: '디스크', nic: '네트워크 포트', gluster: '가상 스토리지',
};

function esc(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function explain(cause: string): string {
  return esc(failures.get(cause) ?? cause);
}

function headline(d: DeviceCheck): string {
  const verdict = verdictOf(d);
  const gap = verdict === 'action' && incomplete(d) ? ' · 일부 미점검' : '';
  return `<p class="summary"><strong>${esc(d.name)}</strong> HCI ${esc(d.version ?? '')}
    <b class="${verdict}">${labels[verdict]}${gap}</b></p>`;
}

function identity(a: AlertItem): string {
  const objects = a.objects.filter(o => !a.nodes.includes(o));
  return esc([titles.get(a.alertType) ?? a.title, ...objects].join(' · '));
}

function tasks(d: DeviceCheck, date: Intl.DateTimeFormat) {
  const licensed = d.alerts.filter(a => licenseAlerts.includes(a.alertType));
  const items = d.alerts.filter(a => !licensed.includes(a)).map(a => {
    const instruction = actions.get(a.alertType);
    const stale = Date.parse(d.checkedAt) - Date.parse(a.lastSeenAt) > 72 * 3600000;
    const nodes = a.nodes.length ? `노드 ${esc(a.nodes.join(', '))} · ` : '';
    const original = instruction ? '' : `<p>${esc(a.alertType)} · ${esc(a.description)}</p>`;
    return {
      critical: a.severity === 'critical',
      body: `<strong>${identity(a)}</strong>${original}<p>${instruction ?? '담당 엔지니어 분류 필요'}</p>
        <small>${nodes}24시간 ${a.occurrences24h === null ? '미확인' : `${a.occurrences24h}회`}
        · 마지막 발생 ${date.format(new Date(a.lastSeenAt))}${stale ? ' · 복구 여부 확인' : ''}</small>`,
    };
  });
  if (d.cluster?.offlineNodes) items.push({ critical: true,
    body: `<strong>오프라인 노드 ${d.cluster.offlineNodes}대</strong><p>현장 담당자 · 전원과 네트워크 연결 확인</p>` });
  const found = (d.nodes ?? []).flatMap(n => n.findings.map(f => ({ ...f, node: n.nodeId })));
  for (const title of new Set(found.map(f => f.title))) {
    const same = found.filter(f => f.title === title);
    items.push({ critical: same.some(f => f.severity === 'action'),
      body: `<strong>${esc(title)}</strong>${same.map(f => `<p>${esc(f.node)} · ${esc(f.detail)}</p>`).join('')}` });
  }
  const expiring = d.licenses.filter(due);
  if (expiring.length || licensed.length) {
    const soonest = expiring.flatMap(l => l.expiresOn ?? []).sort()[0];
    const names = expiring.length ? expiring.map(l => l.name).join(', ') : licensed.map(a => a.objects.join(' ')).join(', ');
    items.unshift({ critical: true, body: `<strong>라이선스 만료 임박${soonest ? ` · 가장 빠른 만료 ${esc(soonest)}` : ''}</strong>
      <p>${renew}</p><small>${esc(names)}</small>` });
  }
  if (d.passwordRemainDays !== null && d.passwordRemainDays <= 14) items.push({ critical: false,
    body: `<strong>점검 계정 비밀번호 ${d.passwordRemainDays}일 뒤 만료</strong><p>담당 엔지니어 · 장비에서 비밀번호 변경 후 점검 설정 갱신</p>` });
  return items.map(i => ({
    critical: i.critical,
    html: `<li><b class="${i.critical ? 'action' : 'attention'}">${i.critical ? '긴급' : '주의'}</b>
      ${esc(d.name)} · ${i.body}</li>`,
  }));
}

function comparison(d: DeviceCheck, prev: DeviceCheck | null, date: Intl.DateTimeFormat): string {
  const diff = compareChecks(prev, d);
  if (diff.baseline === 'none') return '<p>비교 가능한 이전 기록 없음</p>';
  const base = prev ? `<p><small>비교 기준 · ${date.format(new Date(prev.checkedAt))}</small></p>` : '';
  const names = new Map([...(prev?.alerts ?? []), ...d.alerts].map(a => [a.key, identity(a)]));
  const list = (keys: string[]) => keys.map(k => names.get(k)).join(', ') || (comparable(d) ? '없음' : '미확인');
  const continuing = comparable(d) ? `${diff.continuing.length}건 (오늘 할 일에 표시)` : '미확인';
  return `${base}<p>신규 · ${list(diff.added)}</p><p>지속 · ${continuing}</p>
    <p>목록에서 사라짐 · ${comparable(d) ? list(diff.resolved) : '판단 보류'}</p>
    ${diff.resolved.length ? '<p><small>복구됐거나 누군가 콘솔에서 처리한 알림입니다. 실제 상태를 확인하세요.</small></p>' : ''}`;
}

function licenses(d: DeviceCheck): string {
  if (!d.licenses.length) return '<p>확인한 라이선스 없음</p>';
  const rows = d.licenses.map(l => {
    const conflict = l.deviceRemainDays !== null && l.daysLeft !== null && l.daysLeft !== l.deviceRemainDays;
    return `<tr><th scope="row">${esc(l.name)}</th><td>${l.expiresOn === null ? '날짜 미제공' : esc(l.expiresOn)}</td>
      <td>${l.daysLeft ?? '—'}</td><td>${l.deviceRemainDays ?? '—'}${conflict ? ' <b class="attention">불일치</b>' : ''}</td></tr>`;
  });
  const conflicted = rows.some(r => r.includes('불일치'));
  return `<table><thead><tr><th>항목</th><th>만료일</th><th>남은 날</th><th>장비 표시</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>${conflicted ? '<p><small>만료일과 장비가 표시한 남은 일수가 다릅니다. 둘 중 하나라도 30일 이하면 조치 대상으로 봅니다.</small></p>' : ''}`;
}

function cluster(d: DeviceCheck): string {
  const c = d.cluster;
  return c ? `<p>노드 ${c.nodes}대 · 오프라인 ${c.offlineNodes}대 · VM ${c.vms}대 중 ${c.runningVms}대 실행</p>
    <p>메모리 ${c.memoryUsedPct}% · 디스크 ${c.diskUsedPct}% 사용</p>` : '<p>미확인</p>';
}

function nodes(d: DeviceCheck): string {
  return (d.nodes ?? []).map(n => `<p>${esc(n.nodeId)} <b class="${verdictOfNode(n)}">${labels[verdictOfNode(n)]}</b></p>`).join('');
}

function unread(states: DeviceCheck['surfaces'] | NonNullable<DeviceCheck['nodes']>[number]['surfaces'], prefix = ''): string {
  return Object.entries(states).map(([key, s]) => s.status === 'complete' ? '' :
    `<p>${esc(prefix + (new Map(Object.entries(surfaces)).get(key) ?? key))} · ${explain(s.reason)}</p>`).join('');
}

function gaps(d: DeviceCheck): string {
  return (d.outcome === 'not_checked' ? `<p>${explain(d.failure ?? '')}</p>` : unread(d.surfaces))
    + (d.nodes ?? []).map(n => unread(n.surfaces, `노드 ${n.nodeId} `)).join('');
}

export function renderDailyReport(record: DailyRecord, previous: Map<string, DeviceCheck>,
  opts: { timeZone: string }): string {
  const date = new Intl.DateTimeFormat('ko-KR', { timeZone: opts.timeZone, dateStyle: 'medium', timeStyle: 'short' });
  const devices = record.devices;
  const work = devices.flatMap(d => tasks(d, date)).sort((a, b) => Number(b.critical) - Number(a.critical));
  const byDevice = (render: (d: DeviceCheck) => string) => devices.map(d => {
    const content = render(d);
    return content && `${devices.length > 1 ? `<h3>${esc(d.name)}</h3>` : ''}${content}`;
  }).join('');
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(record.site)} · HCI 일일 점검</title><style>${styles}</style></head>
    <body><main><h1>${esc(record.site)} · HCI 일일 점검</h1>
    <p>${date.format(new Date(record.startedAt))} (${esc(opts.timeZone)})</p>
    ${devices.map(headline).join('')}<h2>오늘 할 일</h2>
    ${work.length ? `<ul>${work.map(w => w.html).join('')}</ul>` :
      devices.some(incomplete) || !devices.length ? '<p>담당 엔지니어 · 미점검 항목 재조회</p>' : '<p>추가 조치 없음</p>'}
    <h2>지난 점검과 비교</h2>${byDevice(d => comparison(d, previous.get(d.deviceId) ?? null, date))}
    <h2>라이선스</h2>${byDevice(licenses)}
    <h2>클러스터 요약</h2>${byDevice(cluster)}
    ${devices.some(d => d.nodes) ? `<h2>노드 하드웨어</h2>${byDevice(nodes)}` : ''}
    <h2>점검하지 못한 항목</h2>${byDevice(gaps)}
    <p>${devices.every(d => d.nodes) ? '' : '노드별 하드웨어 상태 · '}볼륨 복제·복구 상태 · VM별 상태 · 백업 성공 여부</p>
    </main></body></html>`;
}
