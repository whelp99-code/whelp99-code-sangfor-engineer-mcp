import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitFeedback, extractLesson, projectLessonReview } from '../packages/sangfor-feedback/src/index.js';
import { testLocalWriteAuthority } from './helpers/local-write-authority.js';

afterEach(() => vi.unstubAllEnvs());
describe('engagement review reminders', () => {
  it('separates products and engagements, deduplicates and does not publish feedback text', async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-'));
    try {
      vi.stubEnv('SANGFOR_FEEDBACK_ROOT', root);
      vi.stubEnv('SANGFOR_ENGAGEMENT_ID', 'one');
      vi.stubEnv('SANGFOR_BLRO_AUTHORITY_STORE', 'local');
      const authority = testLocalWriteAuthority('feedback_lessons');
      const event = await submitFeedback({
        product: 'HCI', feedbackType: 'missing_precheck', feedbackText: 'private-note',
        severity: 'medium', sourceRole: 'engineer',
      }, authority);
      await extractLesson(event.id, authority);
      const recent = await extractLesson(event.id, authority);
      const result = projectLessonReview('HCI');
      expect(result.items).toEqual([{
        id: recent.id, approvalStatus: 'pending_review', authoritative: false, prompt: expect.any(String),
      }]);
      expect(JSON.stringify(result)).not.toContain('private-note');
      expect(projectLessonReview('IAG').items).toEqual([]);
      expect(projectLessonReview('unknown').items).toEqual([]);
      vi.stubEnv('SANGFOR_ENGAGEMENT_ID', 'two');
      expect(projectLessonReview('HCI').items).toEqual([]);
      vi.stubEnv('SANGFOR_ENGAGEMENT_ID', 'one');
      vi.stubEnv('SANGFOR_BLRO_AUTHORITY_STORE', 'postgres');
      expect(projectLessonReview('HCI')).toEqual({ status: 'unavailable', items: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
