import type { RcaCandidate } from './index.js';

export type HciAlertCandidate = RcaCandidate & { caseId: string; score: number };

const SOURCE = 'unsourced field heuristic; no vendor document cited';
const READ_ONLY = '원인을 단정하거나 설정을 변경하지 말고 점검 결과를 PM에게 공유하세요.';

type FamilyId = 'hci_psu_single' | 'hci_nic_rate' | 'hci_storage_offline' | 'hci_vs_bandwidth';

function hit(caseId: FamilyId, cause: string, checkSteps: string[]): HciAlertCandidate {
  return { cause, likelihood: 'medium', checkSteps, fix: READ_ONLY, source: SOURCE, caseId, score: 3 };
}

export function hciClauses(symptom: string): readonly string[] {
  // Keep an omitted subject only between adjacent speed predicates. An explicit
  // second subject or a trailing port qualifier must start a separate clause.
  const speed = String.raw`\d+(?:\.\d+)?\s*(?:gbps|mbps|gbe|ge)\b`;
  const capacity = String.raw`(?:capable of|expected|rated|maximum)\s+${speed}`;
  const actual = String.raw`negotiated\s+(?:at\s+)?${speed}`;
  const contrast = String.raw`(?:\s*,\s*|\s+)\b(?:but|however)\b,?\s+`;
  const pair = new RegExp(
    String.raw`\b(?:${capacity}${contrast}${actual}|${actual}${contrast}${capacity})` +
    String.raw`(?=\s*(?:$|[;.!?\n]|,(?!(?:[^;.!?\n]|\.(?=\d))*\b(?:ports?|nics?|interfaces?|uplinks?|links?|eth)\d*\b)))`, 'gi',
  );
  const parts = symptom.replace(pair, match => match.replace(/\b(?:but|however)\b/i, ' ')).split(/(?:[;!?\n]+|\.(?!\d)|\u2014+|\bbut\b|\bhowever\b|지만|으나)/i).filter(Boolean);
  // Scope status and negation to a subject without splitting numeric speed pairs.
  const newSubject = /(?:,\s*(?:and\s+)?|(?<!\s)\s+and\s+)(?=(?:(?:the|a|an|no|only one|single|physical|virtual|fc)\s+)*(?:psus?|power|nics?|interfaces?|links?|uplinks?|ports?|storage|datastores?|volumes?)\b|전원|물리|가상|스토리지|저장소)/i;
  return parts.flatMap(part => part.split(newSubject));
}

function cleared(clause: string): boolean {
  return /\b(?:cleared|resolved|historical|previously)\b|해제|해소|지난주|과거|이력/.test(clause);
}

function powerActive(clause: string): boolean {
  if (!/power (?:module|suppl(?:y|ies))|\bpsus?\b|전원\s*(?:모듈|공급\s*장치|이중화)|파워\s*모듈/.test(clause)) return false;
  if (cleared(clause) || /\bno (?:psu|power|redundancy (?:loss|lost|alert|issue|fault))|not (?:a )?single|(?:손실|상실)(?:이|은)?\s*없/.test(clause)) return false;
  if (/\bno redundancy\b/.test(clause)) return true;
  return /\bonly (?:one|1)\b|\bsingle[- ](?:psu|power)|\b1\s*(?:of|\/)\s*2\b|one of two|redundancy (?:lost|loss)|하나만|하나씩|하나뿐|1개만|상실|손실/.test(clause);
}

function nicActive(report: string): boolean {
  // Remove packet metrics, not the accompanying link negotiation evidence.
  const clause = report.replace(/\bpacket\s+(?:(?:drop\s+)?rate(?:\s+dropped)?|drops?|loss)\b|\bdrop counters?\b|패킷\s*(?:드롭|손실)/g, ' ');
  if (cleared(clause)) return false;
  if (/(?:\b(?:no|not|never|without)|n['’]t)\s+(?:a\s+|any\s+)?downshift(?:ed|ing|s)?\b/.test(clause)) return false;
  if (/\b(?:not|no|isn['’]t)\s+(?:any\s+)?lower\b|did not drop|doesn['’]t drop|does not drop|not drop|no\b[^.]{0,40}rate drop|rates?\s+match|저하(?:가|는)?\s*없|속도.{0,8}정상|is healthy/.test(clause)) return false;
  if (!/\b(?:nics?|interfaces?|ports?|links?|uplink|physical)\b|포트|물리|인터페이스|링크/.test(clause)) return false;
  if (/rate[- ]drop|speed (?:degraded|dropped)|속도(?:가|는|를)?\s*(?:저하|하락|떨어)/.test(clause)) return true;
  return negotiatedDown(clause);
}

function transportNegated(text: string): boolean {
  return /\bnot\s+fc\b|\bno\s+fc\b|type\s+not\s+fc|isn'?t\s+fc|\bfc\b[^.]{0,32}\bnot\s+used\b|fibre channel[^.]{0,32}not used|fiber channel[^.]{0,32}not used|fc가\s*아니|fc\s*아님|파이버가\s*아니|광채널이\s*아니/.test(text);
}

function mentionsTransport(clause: string): boolean {
  if (transportNegated(clause)) return false;
  return /\bfc\b|fibre channel|fiber channel|파이버|광채널/.test(clause);
}

function negotiatedDown(report: string): boolean {
  // Discard only the denied predicate and its value. A trailing "not expected"
  // must neither veto a drop nor supply a capacity for another comparison.
  const clause = report
    .replace(
      /(?:\b(?:not|never|no|without)|n['’]t)\s+(?:(?:currently|actually|longer|yet|now|fully|really)\s+)*(?:capable|expected|rated|maximum|negotiated)\b(?:\s+(?:(?:of|at|for)\s+)?\d+(?:\.\d+)?\s*(?:gbps|mbps|gbe|ge)\b)?/g,
      ' ',
    )
    .replace(/\bas\s+expected\b/g, ' ');
  if (!/negotiated|협상|downshift/.test(clause)) return false;
  // An earlier qualitative report does not establish the order of the numeric pair.
  if (/\bnegotiated (?:speed|rate) (?:is |has )?(?:lower|degraded|dropped)\b/.test(clause)) return true;
  const speeds = [...clause.matchAll(/(\d+(?:\.\d+)?)\s*(gbps|mbps|gbe|ge)\b/g)]
    .map(match => Number(match[1]) * (match[2] === 'mbps' ? 1 : 1000));
  const capIndex = clause.search(/(?:최대|기대|\b(?:capable|rated|maximum|expected)\b)/);
  if (speeds.length >= 2 && capIndex >= 0) {
    const negIndex = clause.search(/(?:협상|\bnegotiated\b)/);
    return negIndex >= 0 && negIndex < capIndex
      ? speeds[0] < speeds[1] : speeds[0] > speeds[1];
  }
  return /\bdownshift(?:ed)?\b|\bnegotiated (?:at )?(?:a )?(?:lower|degraded)\b|협상\s*속도(?:가|는)?\s*(?:낮|저하)/.test(clause);
}

function storageDown(clause: string): boolean {
  return /offline|오프라인|unavailable|연결\s*끊|끊김|사용할\s*수\s*없|사용\s*불가/.test(clause);
}

function storageNamed(clause: string): boolean {
  return /storage|datastore|volume|볼륨|저장소|데이터스토어|스토리지/.test(clause) || mentionsTransport(clause);
}

function storageActive(clause: string): boolean {
  if (!storageNamed(clause) || !storageDown(clause)) return false;
  if (/(?:\b(?:no|not|never|without)|n't)\s+(?:(?:currently|now|longer|reported|marked|any)\s+)*(?:offline|unavailable)\b/.test(clause)) return false;
  if (/\bno\s+(?:fc\s+|virtual\s+)?(?:storage|datastores?|volumes?)\b[^,;]{0,32}\b(?:offline|unavailable)\b/.test(clause)) return false;
  if (/\bis online\b|(?:오프라인|끊김|사용\s*불가)(?:이|가|은|는)?\s*(?:아니|아님|아닙|없)|끊기지\s*않/.test(clause)) return false;
  if (cleared(clause) && !/\b(is|now|currently)\s+offline\b|가 오프라인|오프라인입니다|연결\s*끊김/.test(clause)) return false;
  if (cleared(clause) && /해제|해소|cleared|resolved/.test(clause)) return false;
  if (/\b(was|were|previously)\b[^.]{0,40}\boffline\b/.test(clause) && !/\b(is|now|currently)\s+offline\b|가 오프라인|오프라인입니다/.test(clause)) return false;
  return true;
}

function storageNet(text: string): boolean {
  return /virtual storage|virtual-storage|storage network|가상\s*스토리지|스토리지\s*(네트워크|망)|가상스토리지/.test(text);
}

function bandwidthDenied(text: string): boolean {
  return /bandwidth matches design|matches design|설계와 일치|대역폭.{0,12}정상|is healthy|정상입니다/.test(text)
    && !/부족|경고|shortage|insufficient|recommend|권고/.test(text);
}

function bandwidthSignal(text: string): boolean {
  if (cleared(text) || bandwidthDenied(text) || !storageNet(text)) return false;
  return /bandwidth|대역|gigabit|gbps|gbe|10ge|기가/.test(text)
    && /check|recommend|권고|부족|경고|shortage|insufficient|점검|확인/.test(text);
}

function bandwidthAcross(symptom: string, clauses: readonly string[]): boolean {
  if (clauses.some(bandwidthSignal)) return true;
  if (clauses.some(bandwidthDenied)) return false;
  return bandwidthSignal(symptom);
}

function storageHit(clauses: readonly string[]): HciAlertCandidate {
  const transportNamed = clauses.some(mentionsTransport);
  if (!transportNamed) {
    return hit('hci_storage_offline',
      '스토리지가 오프라인으로 보고됐고 유형은 모른다. 경로를 말하기 전에 유형을 먼저 확인한다.',
      [
        '유형을 먼저 확인한다. 유형을 묻기 전에는 전송 방식을 단정하지 않는다.',
        '끊긴 동안의 0바이트·0 VM은 빈 것으로 보지 않는다. 아직 참조하는 의존 대상을 확인한다.',
        '삭제하지 않는다. 재연결하지 않는다.',
      ]);
  }
  return hit('hci_storage_offline',
    'FC 저장소 오프라인 경보입니다. 경로와 어레이의 가시성은 아직 확인되지 않았습니다.',
    [
      '의존 VM·백업 작업을 식별하고 HBA 상태, fabric 로그인, multipath 경로 수, 어레이의 LUN 표시를 대조하세요.',
      '끊긴 동안의 0바이트·0 VM은 빈 것으로 보지 않는다.',
      '삭제하지 않는다. 재연결하지 않는다.',
    ]);
}

function bandwidthHit(symptom: string): HciAlertCandidate {
  const compared = /10\s*-?\s*(?:gbe|ge|gbps|gigabit)|10기가|10\s*기가/.test(symptom)
    && /(?:^|[^0-9])1\s*-?\s*(?:gbe|ge|gbps|gigabit)|1기가|1\s*기가|3xge|기가비트/.test(symptom);
  const compare = compared
    ? 'GE 링크와 10GE 권고를 구분하고 실제 피크 이용률·드롭·지연을 대조하세요.'
    : '링크별 협상 속도와 장비 권고값, 피크 이용률·드롭·지연을 대조하세요.';
  return hit('hci_vs_bandwidth',
    '가상 스토리지 대역 권고는 장애 사실이 아니다.',
    [
      `권고를 장애로 보지 않는다. ${compare}`,
      'MTU를 바꾸지 않는다. 보고된 MTU만으로 MTU 장애를 단정하지 않는다.',
      'LACP를 켜지 않는다. 현재 집계 구성과 스위치 양단의 상태만 확인하세요.',
    ]);
}

const ADVICE: Record<Exclude<FamilyId, 'hci_storage_offline' | 'hci_vs_bandwidth'>, () => HciAlertCandidate> = {
  hci_psu_single: () => hit('hci_psu_single',
    '사용 가능한 전원 모듈이 하나뿐이면 이중화 위험이다. 하드웨어 고장은 미확정이다.',
    [
      '보고된 모듈 수를 슬롯과 대조한다. 1 of 2도 이중화 위험이지 확정된 고장이 아니다.',
      'BMC, PDU, feed를 따로 확인한다. 없는 증거는 미확정으로 남긴다.',
      '이 판단으로 하드웨어를 교체하거나 전원 설정을 바꾸지 않는다.',
    ]),
  hci_nic_rate: () => hit('hci_nic_rate',
    '협상 속도는 보고 상태다. 능력치를 요구 속도로 보지 않는다.',
    [
      '협상 속도를 능력치와 요구 속도와 비교한다.',
      '양단을 확인한다. 케이블 불량으로 단정하지 않는다.',
      'VLAN 자식을 부모에 매핑하고 관리 포트는 분리한다. 이중 집계하지 않는다.',
    ]),
};

export function hciAlertCandidates(symptom: string): HciAlertCandidate[] {
  const clauses = hciClauses(symptom);
  const active = new Set<FamilyId>();
  const storageClauses: string[] = [];
  for (const clause of clauses) {
    if (powerActive(clause)) active.add('hci_psu_single');
    if (nicActive(clause)) active.add('hci_nic_rate');
    if (storageActive(clause)) {
      active.add('hci_storage_offline');
      storageClauses.push(clause);
    }
  }
  if (bandwidthAcross(symptom, clauses)) active.add('hci_vs_bandwidth');
  const hits: HciAlertCandidate[] = [];
  if (active.has('hci_psu_single')) hits.push(ADVICE.hci_psu_single());
  if (active.has('hci_nic_rate')) hits.push(ADVICE.hci_nic_rate());
  if (active.has('hci_storage_offline')) hits.push(storageHit(storageClauses));
  if (active.has('hci_vs_bandwidth')) hits.push(bandwidthHit(symptom));
  return hits;
}
