import { nowId, normalizeProduct, activeEngagementId, PRODUCTS, expectedLocalWriteScope, requireLocalWriteAuthority, resolveEngagementScopedData, appendJsonl, foldJsonlById, type LocalWriteAuthority } from '@sangfor/shared';
import { join } from 'node:path';
import { feedbackEventCodec, lessonLearnedCodec } from './runtime-codecs.js';

export interface FeedbackEvent {
  id: string;
  product: string;
  feedbackType: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  feedbackText: string;
  sourceRole: 'user' | 'engineer' | 'codex' | 'verifier' | 'customer';
  status: 'new' | 'lesson_extracted' | 'closed';
}

export interface LessonLearned {
  id: string;
  feedbackId: string;
  product: string;
  lessonTitle: string;
  lessonBody: string;
  rootCause: string;
  recommendedAction: string;
  antiPattern: string;
  approvalStatus: 'pending_review' | 'approved' | 'rejected';
}

// Engagement-scoped: apps/mcp-server reads this same root through
// resolveEngagementScopedData, so resolving it unscoped here would make the
// package write into a different partition than the server reads.
const dir = () => resolveEngagementScopedData('data/feedback', 'SANGFOR_FEEDBACK_ROOT');
const feedbackFile = () => join(dir(), 'feedback.jsonl');
const lessonsFile = () => join(dir(), 'lessons.jsonl');

export class LegacyFeedbackWriteApiError extends Error {
  readonly name = 'LegacyFeedbackWriteApiError';

  constructor(readonly legacyApi: string, readonly replacementApi: string) {
    super(`${legacyApi} requires explicit local write authority; use ${replacementApi}.`);
  }
}

export function submitFeedback(input: Omit<FeedbackEvent, 'id' | 'status'>): FeedbackEvent;
export function submitFeedback(input: Omit<FeedbackEvent, 'id' | 'status'>, injectedAuthority: LocalWriteAuthority): Promise<FeedbackEvent>;
export function submitFeedback(
  input: Omit<FeedbackEvent, 'id' | 'status'>,
  injectedAuthority?: LocalWriteAuthority,
): FeedbackEvent | Promise<FeedbackEvent> {
  if (!injectedAuthority) throw new LegacyFeedbackWriteApiError('submitFeedback', 'submitFeedbackWithAuthority');
  const event: FeedbackEvent = { ...input, product: normalizeProduct(input.product).toString(), id: nowId('feedback'), status: 'new' };
  const authority = requireLocalWriteAuthority(injectedAuthority, expectedLocalWriteScope(
    injectedAuthority, injectedAuthority.projectId, 'feedback_lessons', dir(),
  ));
  return authority.fence.write(authority, { operation: 'feedback.submit', targetPaths: [feedbackFile()] }, () => {
    appendJsonl(feedbackFile(), event);
    return event;
  });
}

export function submitFeedbackWithAuthority(
  input: Omit<FeedbackEvent, 'id' | 'status'>,
  authority: LocalWriteAuthority,
): Promise<FeedbackEvent> {
  return submitFeedback(input, authority);
}

export function extractLesson(feedbackId: string): LessonLearned;
export function extractLesson(feedbackId: string, injectedAuthority: LocalWriteAuthority): Promise<LessonLearned>;
export function extractLesson(
  feedbackId: string,
  injectedAuthority?: LocalWriteAuthority,
): LessonLearned | Promise<LessonLearned> {
  if (!injectedAuthority) throw new LegacyFeedbackWriteApiError('extractLesson', 'extractLessonWithAuthority');
  const authority = requireLocalWriteAuthority(injectedAuthority, expectedLocalWriteScope(
    injectedAuthority, injectedAuthority.projectId, 'feedback_lessons', dir(),
  ));
  return authority.fence.write(authority, { operation: 'feedback.extract-lesson', targetPaths: [feedbackFile(), lessonsFile()] }, () => {
    const event = foldJsonlById(feedbackFile(), feedbackEventCodec).get(feedbackId);
    if (!event) throw new Error(`Unknown feedback: ${feedbackId}`);
    const lesson: LessonLearned = {
      id: nowId('lesson'),
      feedbackId,
      product: event.product,
      lessonTitle: `${event.product} lesson from ${event.feedbackType}`,
      lessonBody: event.feedbackText,
      rootCause: 'MVP extractor: root cause should be reviewed by senior engineer.',
      recommendedAction: 'Add this lesson to config planner precheck, validation or rollback template after review.',
      antiPattern: 'Do not promote unreviewed feedback directly into configuration plan.',
      approvalStatus: 'pending_review'
    };
    appendJsonl(lessonsFile(), lesson);
    appendJsonl(feedbackFile(), { ...event, status: 'lesson_extracted' });
    return lesson;
  });
}

export function extractLessonWithAuthority(feedbackId: string, authority: LocalWriteAuthority): Promise<LessonLearned> {
  return extractLesson(feedbackId, authority);
}

export function listLessons(): LessonLearned[] {
  return [...foldJsonlById(lessonsFile(), lessonLearnedCodec).values()];
}

const reviewPrompts = new Map([
  ['missing_precheck', '이전 사례에서 빠진 사전 점검 항목을 원본 기록과 대조하세요.'],
  ['verification', '검증 항목과 독립 재조회 방법을 다시 확인하세요.'],
  ['rollback', '작업 전 복구 계획과 중단 조건을 다시 확인하세요.'],
]);

/** No unreviewed text, customer data, or eligibility claims cross this boundary. */
export function projectLessonReview(product?: string) {
  if (process.env.SANGFOR_BLRO_AUTHORITY_STORE !== 'local' || !activeEngagementId()) {
    return { status: 'unavailable', items: [] };
  }
  const key = product?.trim().toLowerCase();
  const match = PRODUCTS.find(p => [p.code, p.name, ...p.aliases].some(alias => alias.toLowerCase() === key));
  if (!match) return { status: 'unsupported', items: [] };
  const events = foldJsonlById(feedbackFile(), feedbackEventCodec);
  const seen = new Set<string>();
  const items = [];
  for (const lesson of listLessons().reverse()) {
    const event = events.get(lesson.feedbackId);
    if (!event || event.product !== match.code || lesson.product !== event.product ||
        lesson.approvalStatus === 'rejected' || seen.has(event.id) ||
        !/^lesson_\d+_[a-f0-9]{1,6}$/.test(lesson.id)) continue;
    seen.add(event.id);
    items.push({
      id: lesson.id, approvalStatus: lesson.approvalStatus, authoritative: false,
      prompt: reviewPrompts.get(event.feedbackType) ?? '관련 경험 기록을 검토한 뒤 반영 여부를 결정하세요.',
    });
    if (items.length === 5) break;
  }
  return { status: 'review_only', items };
}
