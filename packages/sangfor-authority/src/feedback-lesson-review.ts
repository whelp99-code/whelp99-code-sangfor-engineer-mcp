import { PRODUCTS } from '@sangfor/shared';
import { z } from 'zod';

export const FEEDBACK_LESSON_READ_PERMISSION = 'feedback:read';

export type PostgresLessonReviewItem = {
  readonly id: string;
  readonly approvalStatus: 'pending_review' | 'approved';
  readonly authoritative: false;
  readonly prompt: string;
};

export type PostgresLessonReviewResult = {
  readonly status: 'review_only' | 'unsupported' | 'unavailable';
  readonly items: readonly PostgresLessonReviewItem[];
};

const feedbackRecordSchema = z.object({
  id: z.string().min(1),
  product: z.string().min(1),
  feedbackType: z.string().min(1),
  status: z.enum(['new', 'lesson_extracted', 'closed']),
});

const lessonRecordSchema = z.object({
  id: z.string().min(1),
  feedbackId: z.string().min(1),
  product: z.string().min(1),
  approvalStatus: z.enum(['pending_review', 'approved', 'rejected']),
});

const cutoverEnvelopeSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
});

const reviewPrompts = new Map<string, string>([
  ['missing_precheck', '이전 사례에서 빠진 사전 점검 항목을 원본 기록과 대조하세요.'],
  ['verification', '검증 항목과 독립 재조회 방법을 다시 확인하세요.'],
  ['rollback', '작업 전 복구 계획과 중단 조건을 다시 확인하세요.'],
]);

function unwrapPayload(kind: string, raw: unknown): unknown {
  if (kind === 'cutover:feedback_lessons') {
    const envelope = cutoverEnvelopeSchema.safeParse(raw);
    return envelope.success ? envelope.data.payload : undefined;
  }
  return raw;
}

/**
 * Projects PostgreSQL-backed `BlroFeedbackLesson` rows into review-only prompts.
 * Never returns raw feedback text, lesson bodies, customer data, or eligibility claims.
 */
export function projectFeedbackLessonsForReview(
  product: string | undefined,
  rows: readonly { readonly kind: string; readonly payload: unknown }[],
): PostgresLessonReviewResult {
  const key = product?.trim().toLowerCase();
  const match = PRODUCTS.find((entry) =>
    [entry.code, entry.name, ...entry.aliases].some((alias) => alias.toLowerCase() === key),
  );
  if (!match) return { status: 'unsupported', items: [] };

  const events = new Map<string, z.infer<typeof feedbackRecordSchema>>();
  const lessons = new Map<string, z.infer<typeof lessonRecordSchema>>();

  for (const row of rows) {
    const candidate = unwrapPayload(row.kind, row.payload);
    const lesson = lessonRecordSchema.safeParse(candidate);
    if (lesson.success) {
      lessons.set(lesson.data.id, lesson.data);
      continue;
    }
    const event = feedbackRecordSchema.safeParse(candidate);
    if (event.success) {
      events.set(event.data.id, event.data);
    }
  }

  const seen = new Set<string>();
  const items: PostgresLessonReviewItem[] = [];
  for (const lesson of [...lessons.values()].reverse()) {
    const event = events.get(lesson.feedbackId);
    if (
      !event
      || event.product !== match.code
      || lesson.product !== event.product
      || lesson.approvalStatus === 'rejected'
      || seen.has(event.id)
      || !/^lesson_\d+_[a-f0-9]{1,6}$/.test(lesson.id)
    ) {
      continue;
    }
    seen.add(event.id);
    items.push({
      id: lesson.id,
      approvalStatus: lesson.approvalStatus,
      authoritative: false,
      prompt: reviewPrompts.get(event.feedbackType) ?? '관련 경험 기록을 검토한 뒤 반영 여부를 결정하세요.',
    });
    if (items.length === 5) break;
  }

  return { status: 'review_only', items };
}
