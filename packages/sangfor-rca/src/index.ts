/**
 * @sangfor/rca — symptom → ranked root-cause candidates + concrete check steps.
 *
 * Knowledge-grounded and conservative: catalogued candidates come from matched
 * cases (product + keyword) and carry a manual/wiki source. HCI alert triage is a
 * separate read-only heuristic and is labeled unsourced. An unrelated symptom
 * returns an empty list rather than a fabricated guess.
 */

import { PRODUCTS } from '@sangfor/shared';
import { hciAlertCandidates } from './hci-alerts.js';

export type Likelihood = 'high' | 'medium' | 'low';

export interface RcaCandidate {
  cause: string;
  likelihood: Likelihood;
  checkSteps: string[];
  fix: string;
  source: string;
}

export interface RcaCase {
  id: string;
  product: string; // product code or 'ALL'
  keywords: string[];
  candidates: RcaCandidate[];
}

export interface RcaResult {
  symptom: string;
  product?: string;
  candidates: Array<RcaCandidate & { caseId: string; score: number }>;
}

const CASES: RcaCase[] = [
  {
    id: 'epp_agent_offline', product: 'EPP',
    keywords: ['agent', 'offline', 'endpoint', 'disconnect', 'not reporting', 'online'],
    candidates: [
      { cause: 'Endpoint network unreachable to EPP manager (firewall/route/DNS)', likelihood: 'high',
        checkSteps: ['에이전트 호스트에서 EPP 관리 IP로 통신 확인(telnet 443)', 'DNS/게이트웨이/프록시 확인', '방화벽 룰에서 관리 포트 허용 확인'],
        fix: '네트워크 경로/방화벽 룰 복구 후 에이전트 재연결 확인', source: 'Athena EPP 6.0.4 User Manual — Agent Deployment / Connectivity' },
      { cause: 'Agent service stopped or self-protection blocking', likelihood: 'medium',
        checkSteps: ['호스트에서 에이전트 서비스 상태 확인', '이벤트 로그에서 crash/quarantine 확인'],
        fix: '서비스 재시작 또는 에이전트 재배포', source: 'Athena EPP 6.0.4 User Manual — Agent Status' },
      { cause: 'Time/certificate mismatch between agent and manager', likelihood: 'low',
        checkSteps: ['호스트/관리자 NTP 동기 확인', '관리자 인증서 만료 확인'],
        fix: 'NTP 동기화·인증서 갱신', source: 'Athena EPP 6.0.4 User Manual — System / NTP' },
    ],
  },
  {
    id: 'iag_auth_fail', product: 'IAG',
    keywords: ['auth', 'authenticate', 'login', 'ldap', 'radius', 'ad', 'bind', 'sso', 'cannot log'],
    candidates: [
      { cause: 'LDAP/AD bind account invalid or insufficient permission', likelihood: 'high',
        checkSteps: ['User Management > Authentication Source에서 bind DN/비밀번호 확인', 'bind 계정 권한/잠금 확인', 'AD 도달성(389/636) 확인'],
        fix: 'bind 계정 자격/권한 복구, 인증소스 재테스트', source: 'Sangfor IAG v13.0.120 User Manual — Access Management / Authentication' },
      { cause: 'RADIUS shared secret mismatch', likelihood: 'medium',
        checkSteps: ['RADIUS 서버와 공유 시크릿 일치 확인', 'RADIUS 서버 도달성(1812) 확인'],
        fix: '공유 시크릿 재설정', source: 'Sangfor IAG v13.0.120 User Manual — RADIUS' },
      { cause: 'Time skew between IAG and identity source', likelihood: 'low',
        checkSteps: ['IAG/AD NTP 동기 확인'], fix: 'NTP 동기화', source: 'Sangfor IAG v13.0.120 User Manual — System / NTP' },
    ],
  },
  {
    id: 'hci_storage_heartbeat', product: 'HCI',
    keywords: ['storage', 'heartbeat', 'cluster', 'unstable', 'latency', 'mtu', 'san', 'node'],
    candidates: [
      { cause: 'Storage network MTU mismatch (jumbo frame not end-to-end)', likelihood: 'high',
        checkSteps: ['노드·스위치의 MTU 설정값을 대조', '기존 오류·드롭 카운터와 지연 발생 시각을 대조'],
        fix: '설정은 바꾸지 않고, 스토리지망 MTU가 end-to-end로 같은지 읽기 전용으로만 대조한다', source: 'HCI 6.11 User Manual — Storage Network / MTU' },
      { cause: 'LACP bonding misconfiguration on storage VLAN', likelihood: 'medium',
        checkSteps: ['스위치 LACP/본딩 상태 확인', '스토리지 VLAN 격리 확인'], fix: '설정은 바꾸지 않고, 본딩과 VLAN 상태만 읽기 전용으로 대조한다', source: 'HCI 6.11 User Manual — Bonding' },
    ],
  },
  {
    id: 'cc_event_source_down', product: 'CC',
    keywords: ['event source', 'sensor', 'no events', 'syslog', 'ntp', 'correlation', 'collector'],
    candidates: [
      { cause: 'Event source/syslog forwarding misconfigured or unreachable', likelihood: 'high',
        checkSteps: ['Events > Event Sources 상태 확인', '소스 장비 syslog 포워딩 대상/포트 확인'],
        fix: '이벤트소스 연동 복구', source: 'Cyber Command 3.0 User Manual — Event Sources' },
      { cause: 'NTP time skew degrading correlation', likelihood: 'medium',
        checkSteps: ['CC/이벤트소스 NTP 동기 확인'], fix: 'NTP 동기화', source: 'Cyber Command 3.0 User Manual — NTP' },
    ],
  },
];

const likelihoodRank: Record<Likelihood, number> = { high: 3, medium: 2, low: 1 };

// Require both a subject and a symptom. A product name or a status query alone
// is not evidence of an incident. Reuse the same cited cases across languages.
const koreanSymptoms: ReadonlyMap<string, readonly RegExp[]> = new Map([
  ['hci_storage_heartbeat', [/(저장소|스토리지|클러스터|노드|하트비트)/, /(지연|불안정|느려|느림|끊김|오류|장애)/]],
  ['iag_auth_fail', [/(인증|로그인|로그\s*인)/, /(거부|실패|불가|안\s*되|안\s*돼|할\s*수\s*없|오류)/]],
  ['epp_agent_offline', [/(에이전트|단말|엔드포인트)/, /(오프라인|연결\s*(해제|실패|끊)|미접속|접속\s*불가)/]],
  ['cc_event_source_down', [/(이벤트|로그\s*수집|센서)/, /(미수집|중단|수신\s*불가|누락|수집.*(않|안\s*돼|안\s*되|실패)|들어오지\s*않)/]],
]);

const RCA_PRODUCT: Readonly<Record<string, string>> = {
  HCI: 'HCI',
  HCI_SCP: 'HCI',
  IAG: 'IAG',
  ENDPOINT_SECURE: 'EPP',
  NDR: 'CC',
  CYBER_COMMAND: 'CC',
};

function fold(value: string): string {
  return value.toLowerCase().replace(/[\s_\-/]+/g, '');
}

function resolveProduct(input?: string): string | undefined {
  if (!input?.trim()) return undefined;
  const folded = fold(input.trim());
  for (const product of PRODUCTS) {
    const names = [product.code, product.name, ...product.aliases];
    if (!names.some(alias => fold(alias) === folded)) continue;
    return RCA_PRODUCT[product.code] ?? product.code;
  }
  return input.trim().toUpperCase();
}

const credential = /(?:password|passwd|pwd|secret|api[_-]?key|authorization|cookie|session(?:id)?|token|비밀번호)["']?\s*(?:[:=]|\bis\b)\s*\S+|\bbearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@|-----BEGIN .*PRIVATE KEY/i;

function deniesLatency(clause: string): boolean {
  return /(지연|불안정|느려|느림|끊김|오류|장애|하트비트).{0,20}(없|아니|해제|해소)/.test(clause)
    || /\b(?:no|not|without|isn't|is not)\b[^.]{0,48}\b(?:latency|unstable|heartbeat)\b/.test(clause)
    || /\b(?:latency|heartbeat|unstable)\b[^.]{0,40}\b(?:cleared|resolved|absent)\b/.test(clause);
}

function heartbeatMatch(symptom: string): boolean {
  const clauses = symptom.split(/\s*(?:[.;!?]+|\u2014+|\bbut\b|지만)\s*/i).filter(Boolean);
  return clauses.some(clause => !deniesLatency(clause) && (
    koreanSymptoms.get('hci_storage_heartbeat')?.every(pattern => pattern.test(clause)) ||
    (/\b(storage|cluster|san|heartbeat)\b/.test(clause) && /\b(latency|unstable)\b/.test(clause)) ||
    (/\bheartbeat\b/.test(clause) && /\b(lost|loss|failed|timeout|missing)\b/.test(clause))
  ));
}

export function suggestRca(symptom: string, product?: string): RcaResult {
  if (typeof symptom !== 'string' || !symptom.trim()) return { symptom: '', candidates: [] };
  const s = symptom.normalize('NFKC').toLowerCase();
  if (credential.test(s) || credential.test(product?.normalize('NFKC') ?? '')) {
    return { symptom: '[credential withheld]', candidates: [] };
  }
  const tokens = new Set(s.split(/[^a-z0-9]+/).filter(Boolean));
  const prod = resolveProduct(product);
  const matches = (k: string) => (/\s/.test(k) ? s.includes(k.toLowerCase()) : tokens.has(k.toLowerCase()));
  const explicitHci = !prod && /\bhci\b|^hyper-converged|\basv\b/.test(s);
  const candidates: RcaResult['candidates'] = !prod || prod === 'HCI' ? hciAlertCandidates(s) : [];
  // An offline datastore alone is not evidence of an endpoint outage.
  const storageOffline = candidates.some(candidate => candidate.caseId === 'hci_storage_offline');
  for (const c of CASES) {
    if (explicitHci && c.product !== 'HCI') continue;
    if (prod && c.product !== 'ALL' && c.product !== prod) continue;
    if (c.id === 'hci_storage_heartbeat' && !heartbeatMatch(s)) continue;
    const koreanMatch = koreanSymptoms.get(c.id)?.every(pattern => pattern.test(s));
    const score = new Set(c.keywords.filter(matches)).size + (koreanMatch ? 2 : 0);
    if (storageOffline && c.id === 'epp_agent_offline' && !koreanMatch && !tokens.has('epp') &&
        !c.keywords.some(keyword => keyword !== 'offline' && matches(keyword))) continue;
    if (score === 0) continue;
    for (const cand of c.candidates) candidates.push({ ...cand, caseId: c.id, score });
  }
  candidates.sort((a, b) => b.score - a.score || likelihoodRank[b.likelihood] - likelihoodRank[a.likelihood]);
  return { symptom, product, candidates };
}
