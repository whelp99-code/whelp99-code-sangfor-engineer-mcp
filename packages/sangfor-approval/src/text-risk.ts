import type { RiskLevel } from '@sangfor/shared';

const critical = [
  'delete', 'shutdown', 'factory reset', 'drop', 'format', 'endpoint isolation',
  'isolate endpoint', 'soar response', 'response action',
];
const high = [
  'apply', 'save', 'remove', 'reboot', 'restart',
  'failover', 'migration start', 'cutover', 'enable policy', 'activate license',
  'password', 'otp', 'mfa', 'production', 'agent deployment',
  'route change', 'nat change', 'interface change', 'vm power',
  'power off', 'power on', 'vm migrate', 'security policy', 'policy change',
];

/** An advisory classification, never authority to execute. */
export function classifyTextRisk(text: string): RiskLevel {
  const value = text.normalize('NFKC').toLowerCase();
  const contains = (term: string) => value.includes(term);
  if (critical.some(contains) || /삭제|공장\s*초기화|포맷|전원\s*(?:차단|종료|끄)|시스템\s*종료|단말\s*격리/.test(value)) {
    return 'critical';
  }
  if (high.some(contains) || /재\s*(?:부팅|시작|기동)|적용|비밀\s*번호|(?:정책|설정|구성|라우팅|인터페이스)(?:을|를)?\s*(?:변경|수정|저장)|장애\s*조치|이관\s*시작/.test(value)) {
    return 'high';
  }
  return ['network', 'policy', 'storage', 'migration', 'route', 'nat', 'interface'].some(contains) ? 'medium' : 'low';
}
