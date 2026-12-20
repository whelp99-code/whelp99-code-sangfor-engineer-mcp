import { describe, expect, it } from 'vitest';
import {
  BlroAuthorityStore,
  parseCutoverRecord,
  projectFeedbackLessonsForReview,
  type AuthorityDatabase,
  type SqlExecutor,
} from '../packages/sangfor-authority/src/index.js';
import { recordEnvelope, stableTargetId } from '../packages/sangfor-authority/src/cutover/target-common.js';

function cutoverRow(record: Record<string, unknown>, source: 'feedback.jsonl' | 'lessons.jsonl', ordinal: number) {
  const key = `${source}:${String(record.id)}:${ordinal}`;
  const parsed = parseCutoverRecord({
    key,
    payload: record,
    provenance: {
      tenantId: 't1',
      projectId: 'p1',
      sourceRoot: '/tmp/source',
      source,
      ordinal,
      sourceSha256: 'a'.repeat(64),
    },
  });
  return {
    id: stableTargetId('feedback_lessons', key),
    kind: 'cutover:feedback_lessons',
    payload: JSON.parse(recordEnvelope(parsed)) as unknown,
  };
}

describe('projectFeedbackLessonsForReview (PostgreSQL lesson reuse projection)', () => {
  it('unwraps real cutoverRecord envelopes, separates products, deduplicates by feedbackId, skips rejected/malformed IDs, and never leaks raw text', () => {
    const rows = [
      cutoverRow({
        id: 'feedback_1_a1',
        product: 'HCI',
        feedbackType: 'missing_precheck',
        feedbackText: 'CUSTOMER-SECRET-NOTE-1',
        severity: 'high',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }, 'feedback.jsonl', 0),
      cutoverRow({
        id: 'feedback_2_b2',
        product: 'HCI',
        feedbackType: 'rollback',
        feedbackText: 'CUSTOMER-SECRET-NOTE-2',
        severity: 'medium',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }, 'feedback.jsonl', 1),
      cutoverRow({
        id: 'feedback_3_c3',
        product: 'IAG',
        feedbackType: 'verification',
        feedbackText: 'IAG-ONLY-NOTE',
        severity: 'low',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }, 'feedback.jsonl', 2),
      cutoverRow({
        id: 'lesson_100_a1',
        feedbackId: 'feedback_1_a1',
        product: 'HCI',
        lessonTitle: 'older duplicate',
        lessonBody: 'RAW-BODY-1',
        approvalStatus: 'pending_review',
      }, 'lessons.jsonl', 0),
      cutoverRow({
        id: 'lesson_200_a2',
        feedbackId: 'feedback_1_a1',
        product: 'HCI',
        lessonTitle: 'newer duplicate',
        lessonBody: 'RAW-BODY-2',
        approvalStatus: 'approved',
      }, 'lessons.jsonl', 1),
      cutoverRow({
        id: 'lesson_300_b3',
        feedbackId: 'feedback_2_b2',
        product: 'HCI',
        lessonTitle: 'rejected lesson',
        lessonBody: 'RAW-BODY-3',
        approvalStatus: 'rejected',
      }, 'lessons.jsonl', 2),
      cutoverRow({
        id: 'lesson_400_c4',
        feedbackId: 'feedback_3_c3',
        product: 'IAG',
        lessonTitle: 'iag lesson',
        lessonBody: 'RAW-BODY-4',
        approvalStatus: 'pending_review',
      }, 'lessons.jsonl', 3),
      cutoverRow({
        id: 'invalid-id',
        feedbackId: 'feedback_2_b2',
        product: 'HCI',
        lessonTitle: 'invalid id',
        lessonBody: 'RAW-BODY-5',
        approvalStatus: 'approved',
      }, 'lessons.jsonl', 4),
    ];

    const hci = projectFeedbackLessonsForReview('HCI', rows);
    expect(hci).toEqual({
      status: 'review_only',
      items: [{
        id: 'lesson_200_a2',
        approvalStatus: 'approved',
        authoritative: false,
        prompt: '이전 사례에서 빠진 사전 점검 항목을 원본 기록과 대조하세요.',
      }],
    });
    expect(JSON.stringify(hci)).not.toContain('CUSTOMER-SECRET-NOTE');
    expect(JSON.stringify(hci)).not.toContain('RAW-BODY');

    const iag = projectFeedbackLessonsForReview('IAG', rows);
    expect(iag.items.map((item) => item.id)).toEqual(['lesson_400_c4']);
    expect(projectFeedbackLessonsForReview('unknown-product', rows)).toEqual({
      status: 'unsupported',
      items: [],
    });
  });

  it('orders cutover rows by provenance ordinal so hash-ordered IDs cannot resurrect a rejected lesson', () => {
    const fb = cutoverRow({
      id: 'feedback_1_a1',
      product: 'HCI',
      feedbackType: 'missing_precheck',
      status: 'lesson_extracted',
    }, 'feedback.jsonl', 0);
    const pending = cutoverRow({
      id: 'lesson_100_a1',
      feedbackId: 'feedback_1_a1',
      product: 'HCI',
      approvalStatus: 'pending_review',
    }, 'lessons.jsonl', 0);
    const rejected = cutoverRow({
      id: 'lesson_100_a1',
      feedbackId: 'feedback_1_a1',
      product: 'HCI',
      approvalStatus: 'rejected',
    }, 'lessons.jsonl', 1);

    // Feed rejected (ordinal 1) BEFORE pending (ordinal 0), mimicking hash-ordered SQL rows
    const outOfOrder = [fb, rejected, pending];
    expect(projectFeedbackLessonsForReview('HCI', outOfOrder)).toEqual({
      status: 'review_only',
      items: [],
    });
  });

  it('caps review items at 5 per product selecting the highest ordinals', () => {
    const rows = Array.from({ length: 7 }, (_, index) => [
      cutoverRow({
        id: `feedback_${index + 1}_aa`,
        product: 'HCI_SCP',
        feedbackType: 'verification',
        status: 'lesson_extracted',
      }, 'feedback.jsonl', index),
      cutoverRow({
        id: `lesson_${100 + index}_a${index}`,
        feedbackId: `feedback_${index + 1}_aa`,
        product: 'HCI_SCP',
        approvalStatus: 'pending_review',
      }, 'lessons.jsonl', index),
    ]).flat();

    // Sort by cutover hash ID to mimic single-transaction SQL tie-breaking
    const hashOrdered = [...rows].sort((a, b) => a.id.localeCompare(b.id));
    const result = projectFeedbackLessonsForReview('HCI_SCP', hashOrdered);
    expect(result.status).toBe('review_only');
    expect(result.items).toHaveLength(5);
    expect(result.items.map((item) => item.id)).toEqual([
      'lesson_106_a6',
      'lesson_105_a5',
      'lesson_104_a4',
      'lesson_103_a3',
      'lesson_102_a2',
    ]);
  });

  it('fails closed (unavailable) when unauthorized or when the authority database throws', async () => {
    const deniedDb: AuthorityDatabase = {
      $executeRawUnsafe: async () => 0,
      $queryRawUnsafe: async <R>() => [] as unknown as R,
      async $transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
        const tx: SqlExecutor = {
          $executeRawUnsafe: async () => 0,
          $queryRawUnsafe: async <R>() => [{
            tenantActive: true,
            projectActive: true,
            actorType: 'human_pm',
            actorActive: true,
            roleId: 'r1',
            roleActive: true,
            permissions: ['case:read'], // missing feedback:read
            membershipActive: true,
          }] as unknown as R,
        };
        return fn(tx);
      },
    };
    const deniedStore = new BlroAuthorityStore(deniedDb);
    expect(await deniedStore.projectLessonReview({
      tenantId: 't1',
      projectId: 'p1',
      actorId: 'a1',
      product: 'HCI',
    })).toEqual({ status: 'unavailable', items: [] });

    const brokenDb: AuthorityDatabase = {
      $executeRawUnsafe: async () => 0,
      $queryRawUnsafe: async <R>() => [] as unknown as R,
      async $transaction<T>(): Promise<T> {
        throw new Error('connection lost');
      },
    };
    const brokenStore = new BlroAuthorityStore(brokenDb);
    expect(await brokenStore.projectLessonReview({
      tenantId: 't1',
      projectId: 'p1',
      actorId: 'a1',
      product: 'HCI',
    })).toEqual({ status: 'unavailable', items: [] });
  });
});
