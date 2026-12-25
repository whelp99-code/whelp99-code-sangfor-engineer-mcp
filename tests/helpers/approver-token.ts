import { createHash } from 'node:crypto';

export const APPROVER_TOKEN = 'jmpark-approver-token';
export const APPROVERS = { jmpark: createHash('sha256').update(APPROVER_TOKEN).digest('hex') };
