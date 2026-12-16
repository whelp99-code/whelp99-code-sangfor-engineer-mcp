import { describe, expect, it } from 'vitest';
import { requiresApprovalForText } from '@sangfor/approval';

describe('field request risk advisory', () => {
  it.each([
    ['스토리지 볼륨 삭제 후 재시작', 'critical', true],
    ['노드 공장 초기화', 'critical', true],
    ['운영 노드 재부팅', 'high', true],
    ['네트워크 설정을 변경해 주세요', 'high', true],
    ['정책 적용 요청', 'high', true],
    ['저장소 현황 보고서 조회', 'low', false],
    ['apply then delete', 'critical', true],
    ['restart a node', 'high', true],
  ])('classifies %s before planning', (text, riskLevel, required) => {
    expect(requiresApprovalForText(text)).toMatchObject({riskLevel, required});
  });
});
