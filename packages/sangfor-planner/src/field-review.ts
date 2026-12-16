import { PRODUCTS } from '@sangfor/shared';
import { z } from 'zod';
import { evaluateEngineerFormula, type EngineerFormulaOperand } from '../../sangfor-sizing/src/engineer-calculations.js';

const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const gib = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
const hardware = z.number().int().positive().max(1_000_000);
const snapshot = z.object({ sourceRef: ref, totalGiB: gib.positive(), usedGiB: gib }).strict();
const existing = snapshot.partial({ totalGiB: true, usedGiB: true }).extend({
  mode: z.literal('existing'),
  demandGiB: gib.optional(),
  minimumGiB: gib.optional(),
  readBack: snapshot.optional(),
}).strict();
const proposed = z.object({
  mode: z.literal('new'), sourceRef: ref, nodes: hardware.optional(),
  coresPerNode: hardware.optional(), ramGiBPerNode: hardware.optional(),
  haRequested: z.boolean().optional(),
}).strict();
const review = z.discriminatedUnion('mode', [existing, proposed]);
type Existing = z.infer<typeof existing>;

function operand(id: string, value: number | undefined): EngineerFormulaOperand | undefined {
  if (value === undefined) return undefined;
  return {
    id, collectionStatus: 'complete', sourceKind: 'provided',
    value: { presence: 'known', data: { kind: 'number', number: value, unit: 'GiB' } },
  };
}

function storage(input: Existing) {
  const roles = {
    total: operand('totalGiB', input.totalGiB),
    used: operand('usedGiB', input.usedGiB),
    demand: operand('demandGiB', input.demandGiB),
  };
  const calculations = (['confirmed-remaining-capacity', 'confirmed-utilization-ratio', 'demand-headroom'] as const)
    .map(formulaId => evaluateEngineerFormula({ id: formulaId, formulaId, roles }));
  const [freeGiB, utilizationPercent, headroomGiB] = calculations.map(({ result }) =>
    result?.presence === 'known' && result.data.kind === 'number' ? result.data.number : null);
  const minimum = input.minimumGiB;
  const deltaGiB = headroomGiB === null || minimum === undefined ? null : headroomGiB - minimum;
  const forecast = deltaGiB === null ? 'unresolved' : deltaGiB < 0 ? 'change_needed' : 'satisfied';
  const comparison = compare(input);
  const stopForReview = input.readBack !== undefined && comparison.status !== 'match';
  const decision = stopForReview ? 'unresolved' : forecast;
  const missing = (['totalGiB', 'usedGiB', 'demandGiB', 'minimumGiB'] as const).filter(key => input[key] === undefined);
  const action = {
    requirement: 'minimumGiB', evidenceRefs: [...new Set([input.sourceRef, ...(input.readBack ? [input.readBack.sourceRef] : [])])],
    scope: 'storage-headroom',
    next: stopForReview ? '재확인 자료가 일치하지 않거나 독립성이 확인되지 않았습니다. 중단하고 별도 자료를 확보하세요.'
      : decision === 'unresolved' ? '누락된 용량 근거를 확보하세요.'
      : decision === 'change_needed' ? `요청 반영 후 ${Math.abs(deltaGiB ?? 0)} GiB 부족합니다. 증설 또는 수요 조정을 검토하세요.`
        : '용량 기준만 충족합니다. HA·복제 여유와 작업창을 별도 확인하세요.',
    verify: '별도 수집본에서 동일 풀의 총량 및 사용량을 대조하고 잔여량을 다시 계산하세요.',
    stop: '다른 풀, 수집 누락, 실측 불일치 또는 승인 범위 변경 시 작업을 중단하세요.',
    recovery: '변경 전 증적을 보존하고 별도 승인된 복구 계획을 요청하세요.',
  };
  return {
    sourceKind: 'provided_snapshot', calculations, freeGiB, utilizationPercent, headroomGiB,
    totalGiB: input.totalGiB ?? null, usedGiB: input.usedGiB ?? null, demandGiB: input.demandGiB ?? null,
    minimumGiB: minimum ?? null, deltaGiB, forecast, decision, missing, action, comparison,
  };
}

// Comparing two supplied captures is not an independent device verification.
function compare({ sourceRef, totalGiB, usedGiB, demandGiB, readBack }: Existing) {
  if (!readBack || readBack.sourceRef === sourceRef || totalGiB === undefined ||
      usedGiB === undefined || demandGiB === undefined || usedGiB + demandGiB > totalGiB) {
    return { status: 'indeterminate', deviceVerified: false };
  }
  const expectedUsedGiB = usedGiB + demandGiB;
  return {
    status: readBack.totalGiB === totalGiB && readBack.usedGiB === expectedUsedGiB ? 'match' : 'drift',
    expectedUsedGiB, reportedUsedGiB: readBack.usedGiB, sourceRef: readBack.sourceRef,
    deviceVerified: false,
  };
}

function design(input: z.infer<typeof proposed>) {
  const { nodes, coresPerNode, ramGiBPerNode, haRequested } = input;
  const missing = (['nodes', 'coresPerNode', 'ramGiBPerNode', 'haRequested'] as const)
    .filter(key => input[key] === undefined);
  return {
    sourceKind: 'proposed', decision: 'unresolved', missing, nodes, coresPerNode, ramGiBPerNode, haRequested,
    rawCores: nodes && coresPerNode ? nodes * coresPerNode : null,
    rawRamGiB: nodes && ramGiBPerNode ? nodes * ramGiBPerNode : null,
    action: {
      requirement: 'proposed-hardware', scope: 'raw-resources', evidenceRefs: [input.sourceRef],
      next: '노드별 제안 사양과 장애 시 필요한 자원을 검토하세요. 합계는 예약분을 빼기 전입니다.',
      verify: '장비별 CPU·RAM, 스토리지 복제 정책 및 버전별 공식 사이징 자료를 대조하세요.',
      stop: '사양 불일치 또는 장애 시 수용량 미확인 상태에서는 구축을 승인하지 마세요.',
      recovery: '설계를 수정하고 새 사양으로 검토를 다시 요청하세요.',
    },
  };
}

export function reviewFieldCase(product: string | undefined, raw: unknown) {
  const parsed = review.safeParse(raw);
  // Require a complete catalog match. normalizeProduct defaults unknown input to HCI.
  const key = product?.trim().toLowerCase();
  const entry = PRODUCTS.find(({ code, name, aliases }) =>
    [code, name, ...aliases].some(value => value.toLowerCase() === key));
  if ((entry?.code !== 'HCI' && entry?.code !== 'HCI_SCP') || !parsed.success) {
    throw new TypeError('INVALID_HCI_CASE');
  }
  const input = parsed.data;
  if (input.mode === 'existing') {
    const valid = (total?: number, used?: number) => total === undefined || used === undefined || used <= total;
    if (!valid(input.totalGiB, input.usedGiB) || !valid(input.readBack?.totalGiB, input.readBack?.usedGiB)) {
      throw new TypeError('INCONSISTENT_CAPACITY');
    }
  }
  const assessment = input.mode === 'existing' ? storage(input) : design(input);
  return {
    ...assessment, mode: input.mode, sourceRef: input.sourceRef, haStatus: 'unknown', officialBom: false,
    unknowns: [...assessment.missing, 'haStatus', 'replicationPolicy', 'reservedCapacity'],
    liveProof: false, fieldAccepted: false, mutationAttempted: false, approvalGranted: false,
    report: `[${input.sourceRef}] ${assessment.action.next} ${assessment.action.verify} HA와 복제·예약 용량은 미확인입니다. 현장 인수 결과가 아닙니다.`,
  };
}
