import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from './tower-contract.js';

export type ApproverDigests = Readonly<Record<string, string>>;

// SANGFOR_TOWER_APPROVERS: {"<승인자>": "<개인 토큰의 SHA-256 hex>"}. 원문 토큰은 서버에 두지 않는다.
export function parseApprovers(raw: string | undefined): ApproverDigests {
  if (!raw?.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('SANGFOR_TOWER_APPROVERS must be a JSON object');
  const entries = Object.entries(parsed);
  if (entries.some(([name, digest]) => !name.trim() || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))) {
    throw new Error('SANGFOR_TOWER_APPROVERS values must be lowercase SHA-256 hex digests');
  }
  if (new Set(entries.map(([, digest]) => digest)).size !== entries.length) throw new Error('SANGFOR_TOWER_APPROVERS tokens must be unique per approver');
  return Object.fromEntries(entries);
}

export function requireApprover(token: string | string[] | undefined, approvers: ApproverDigests, claimed?: string): string {
  const presented = createHash('sha256').update(typeof token === 'string' ? token : '').digest();
  const name = Object.entries(approvers).find(([, digest]) => timingSafeEqual(presented, Buffer.from(digest, 'hex')))?.[0];
  if (name === undefined) throw new ApiError(403, 'APPROVER_IDENTITY_REQUIRED: 등록된 승인자 토큰이 필요합니다');
  if (claimed?.trim() && claimed.trim() !== name) throw new ApiError(403, 'APPROVER_IDENTITY_MISMATCH: 요청한 이름이 승인자 토큰과 다릅니다');
  return name;
}
