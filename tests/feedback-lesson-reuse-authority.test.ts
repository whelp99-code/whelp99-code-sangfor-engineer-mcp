import { describe, expect, it } from 'vitest';
import {
  BlroAuthorityStore,
  projectFeedbackLessonsForReview,
  type AuthorityDatabase,
  type SqlExecutor,
} from '../packages/sangfor-authority/src/index.js';

function cutoverRow(record: Record<string, unknown>) {
  return {
    kind: 'cutover:feedback_lessons',
    payload: {
      key: `${String(record.id)}`,
      payload: record,
      provenance: {
        tenantId: 't1',
        projectId: 'p1',
        sourceRoot: '/tmp/source',
        source: 'lessons.jsonl',
        ordinal: 0,
        sourceSha256: 'a'.repeat(64),
      },
    },
  };
}

describe('projectFeedbackLessonsForReview (PostgreSQL lesson reuse projection)', () => {
  it('separates products, deduplicates by feedbackId, skips rejected/malformed IDs, caps at 5, and never leaks raw feedback text', () => {
    const rows = [
      cutoverRow({
        id: 'feedback_1_a1',
        product: 'HCI',
        feedbackType: 'missing_precheck',
        feedbackText: 'CUSTOMER-SECRET-NOTE-1',
        severity: 'high',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }),
      cutoverRow({
        id: 'feedback_2_b2',
        product: 'HCI',
        feedbackType: 'rollback',
        feedbackText: 'CUSTOMER-SECRET-NOTE-2',
        severity: 'medium',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }),
      cutoverRow({
        id: 'feedback_3_c3',
        product: 'IAG',
        feedbackType: 'verification',
        feedbackText: 'IAG-ONLY-NOTE',
        severity: 'low',
        sourceRole: 'engineer',
        status: 'lesson_extracted',
      }),
      cutoverRow({
        id: 'lesson_100_a1',
        feedbackId: 'feedback_1_a1',
        product: 'HCI',
        lessonTitle: 'older duplicate',
        lessonBody: 'RAW-BODY-1',
        approvalStatus: 'pending_review',
      }),
      cutoverRow({
        id: 'lesson_200_a2',
        feedbackId: 'feedback_1_a1',
        product: 'HCI',
        lessonTitle: 'newer duplicate',
        lessonBody: 'RAW-BODY-2',
        approvalStatus: 'approved',
      }),
      cutoverRow({
        id: 'lesson_300_b3',
        feedbackId: 'feedback_2_b2',
        product: 'HCI',
        lessonTitle: 'rejected lesson',
        lessonBody: 'RAW-BODY-3',
        approvalStatus: 'rejected',
      }),
      cutoverRow({
        id: 'lesson_400_c4',
        feedbackId: 'feedback_3_c3',
        product: 'IAG',
        lessonTitle: 'iag lesson',
        lessonBody: 'RAW-BODY-4',
        approvalStatus: 'pending_review',
      }),
      cutoverRow({
        id: 'invalid-id',
        feedbackId: 'feedback_2_b2',
        product: 'HCI',
        lessonTitle: 'invalid id',
        lessonBody: 'RAW-BODY-5',
        approvalStatus: 'approved',
      }),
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

  it('caps review items at 5 per product', () => {
    const rows = Array.from({ length: 7 }, (_, index) => [
      cutoverRow({
        id: `feedback_${index + 1}_aa`,
        product: 'HCI_SCP',
        feedbackType: 'verification',
        status: 'lesson_extracted',
      }),
      cutoverRow({
        id: `lesson_${100 + index}_a${index}`,
        feedbackId: `feedback_${index + 1}_aa`,
        product: 'HCI_SCP',
        approvalStatus: 'pending_review',
      }),
    ]).flat();

    const result = projectFeedbackLessonsForReview('HCI_SCP', rows);
    expect(result.status).toBe('review_only');
    expect(result.items).toHaveLength(5);
    expect(result.items[0]?.id).toBe('lesson_106_a6');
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
