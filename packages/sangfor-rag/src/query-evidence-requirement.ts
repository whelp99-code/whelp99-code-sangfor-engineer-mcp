function asksForSupportedCapacity(part: string): boolean {
  return /용량/.test(part) && /지원(?:하는|되는|할|\s*가능|\s*최대|\s*용량)|용량\s*(?:한도|제한)/.test(part)
    && !/실제|잔여|남은|여유|사용량|사용률|사용\s*중|할당|접속|로그인|설치|실행\s*중|연결된/.test(part);
}

/** Public manuals describe procedures, not the current state of a customer's instance. */
export function requiresLiveRuntimeEvidence(query: string): boolean {
  // A mixed request must never obtain a current value from public manuals.
  // Keep procedural and hypothetical questions eligible for document search.
  const parts = query.normalize('NFKC').split(/[;?!\n]|(?:알려|보여|조회해|확인해)(?:주|줘)?고|그리고|[,，]\s*/u);
  const liveKorean = parts.some(part => {
    if (asksForSupportedCapacity(part)) return false;
    if (/경우|한다면|했을\s*때|하면|방법|절차|어떻게|어디서/.test(part)) return false;
    const scoped = /우리|저희|고객|현재|지금|오늘|실시간|이\s*장비|내\s*클러스터/.test(part);
    const quantity = /몇|얼마|어느|누구|알려|보여|나열|보고해|확인해/.test(part);
    const fact = /용량|잔여|여유|남은|접속|로그인|가동|실행\s*중|할당|사용량|사용률|설치|펌웨어|연결된/.test(part);
    return scoped && quantity && fact;
  });
  if (liveKorean) return true;
  const clauses = query.split(/\n|;|[?!]\s+|\band\s+(?=(?:how|what|which|who|show|list|tell)\b)/iu).map(part => part.trim()).filter(Boolean);
  return clauses.some(clause => {
    const instance = /\b(?:our|my|customer(?:'s)?|this\s+(?:device|cluster|appliance|deployment))\b|우리|저희|고객|내\s*(?:장비|클러스터|환경)/iu.test(clause);
    if (!instance) return false;
    // "How many are connected?" asks for a value; "how can I check?" asks for a procedure.
    const procedure = /\bhow\s+(?:to|do|does|can|could|should|would)\b|\bwhere\s+(?:can|do|should)\s+(?:i|we)\b|\b(?:steps|procedure|instructions)\s+(?:to|for)\b|방법|절차|어떻게\s*(?:확인|조회|설정|구성|찾|보)/iu.test(clause);
    const hypothetical = /\b(?:what|how|which|why)\b.*\bif\b|\b(?:suppose|assuming|hypothetically)\b|경우|한다면|했을\s*때|하면/iu.test(clause);
    if (procedure || hypothetical) return false;
    const current = /\b(?:current|currently|now|today|presently|at\s+this\s+moment|right\s+now)\b|현재|지금|오늘|실시간/iu.test(clause);
    const state = /\b(?:actual|real-world|connected|installed|configured|enabled|disabled|logged|remaining|available|running|assigned|active|stopped|private\s+keys?|passwords?|credentials?)\b|실제|설치|접속|로그인|남은|잔여|사용\s*중|켜져|꺼져|비밀번호|개인\s*키/iu.test(clause);
    const request = /\b(?:what|which|who|how\s+many|how\s+much|list|show|tell|identify|give|provide|report|check|find)\b|\b(?:is|are|does|do|has|have)\s+(?:our|my|this)\b|무엇|누구|몇|얼마|알려|나열|보여|확인|인가요|있나요/iu.test(clause);
    return request && (state || (current && !asksForSupportedCapacity(clause)));
  });
}
