import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BlroAuthorityStore } from '../../packages/sangfor-authority/src/authority-store.js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL?.trim()) {
  throw new Error('DATABASE_URL is required for mandatory Postgres feedback lesson reuse verification');
}

const suffix = randomUUID();
const tenantId = `lesson-tenant-${suffix}`;
const projectId = `lesson-project-${suffix}`;
const otherProjectId = `lesson-other-${suffix}`;
const actorId = `lesson-actor-${suffix}`;
const deniedActorId = `lesson-denied-${suffix}`;
const otherActorId = `lesson-actor-b-${suffix}`;
const readerRoleId = `lesson-role-read-${suffix}`;
const deniedRoleId = `lesson-role-denied-${suffix}`;

describe('PostgreSQL feedback lesson reuse under RLS', () => {
  let prisma: PrismaClient;
  let store: BlroAuthorityStore;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
    store = new BlroAuthorityStore(prisma);
    await prisma.$executeRawUnsafe(`INSERT INTO "BlroTenant" ("id","name") VALUES ($1,$2)`, tenantId, 'LessonReuse');
    await prisma.$executeRawUnsafe(
      `INSERT INTO "BlroRole" ("id","tenantId","name","permissions") VALUES ($1,$2,$3,ARRAY['feedback:read'])`,
      readerRoleId, tenantId, 'Feedback reader',
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "BlroRole" ("id","tenantId","name","permissions") VALUES ($1,$2,$3,ARRAY['case:read'])`,
      deniedRoleId, tenantId, 'No feedback permission',
    );
    for (const [id, actor, role] of [
      [projectId, actorId, readerRoleId],
      [otherProjectId, otherActorId, readerRoleId],
    ] as const) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.project_id', $1, true)`, id);
        await tx.$executeRawUnsafe(`INSERT INTO "BlroProject" ("id","tenantId","name") VALUES ($1,$2,$3)`, id, tenantId, id);
        await tx.$executeRawUnsafe(
          `INSERT INTO "BlroActor" ("id","tenantId","displayName","actorType") VALUES ($1,$2,$3,'human_pm') ON CONFLICT ("id") DO NOTHING`,
          actor, tenantId, actor,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO "BlroMembership" ("id","projectId","actorId","tenantId","roleId") VALUES ($1,$2,$3,$4,$5)`,
          `mem-${id}`, id, actor, tenantId, role,
        );
      });
    }
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SELECT set_config('app.project_id', $1, true)`, projectId);
      await tx.$executeRawUnsafe(
        `INSERT INTO "BlroActor" ("id","tenantId","displayName","actorType") VALUES ($1,$2,$3,'human_pm') ON CONFLICT ("id") DO NOTHING`,
        deniedActorId, tenantId, deniedActorId,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "BlroMembership" ("id","projectId","actorId","tenantId","roleId") VALUES ($1,$2,$3,$4,$5)`,
        `mem-denied-${projectId}`, projectId, deniedActorId, tenantId, deniedRoleId,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "BlroFeedbackLesson" ("id","tenantId","projectId","kind","payload") VALUES ($1,$2,$3,'cutover:feedback_lessons',$4::jsonb)`,
        `fb-row-${suffix}`, tenantId, projectId,
        JSON.stringify({
          key: 'feedback_1_aa',
          payload: {
            id: 'feedback_1_aa',
            product: 'HCI',
            feedbackType: 'missing_precheck',
            feedbackText: 'PRIVATE-CUSTOMER-FEEDBACK',
            severity: 'high',
            sourceRole: 'engineer',
            status: 'lesson_extracted',
          },
        }),
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "BlroFeedbackLesson" ("id","tenantId","projectId","kind","payload") VALUES ($1,$2,$3,'cutover:feedback_lessons',$4::jsonb)`,
        `ls-row-${suffix}`, tenantId, projectId,
        JSON.stringify({
          key: 'lesson_100_a1',
          payload: {
            id: 'lesson_100_a1',
            feedbackId: 'feedback_1_aa',
            product: 'HCI',
            lessonTitle: 'HCI precheck lesson',
            lessonBody: 'PRIVATE-LESSON-BODY',
            approvalStatus: 'pending_review',
          },
        }),
      );
    });
  });

  afterAll(async () => {
    for (const id of [projectId, otherProjectId]) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.project_id', $1, true)`, id);
        await tx.$executeRawUnsafe(`DELETE FROM "BlroFeedbackLesson" WHERE "projectId"=$1`, id);
        await tx.$executeRawUnsafe(`DELETE FROM "BlroMembership" WHERE "projectId"=$1`, id);
        await tx.$executeRawUnsafe(`DELETE FROM "BlroProject" WHERE "id"=$1`, id);
      });
    }
    await prisma.$executeRawUnsafe(`DELETE FROM "BlroRole" WHERE "id" IN ($1,$2)`, readerRoleId, deniedRoleId);
    await prisma.$executeRawUnsafe(`DELETE FROM "BlroActor" WHERE "id" IN ($1,$2,$3)`, actorId, deniedActorId, otherActorId);
    await prisma.$executeRawUnsafe(`DELETE FROM "BlroTenant" WHERE "id"=$1`, tenantId);
    await prisma.$disconnect();
  });

  it('reuses project-scoped lessons without leaking raw text, isolates other projects under RLS, and refuses unauthorized actors', async () => {
    const allowed = await store.projectLessonReview({
      tenantId, projectId, actorId, product: 'HCI',
    });
    expect(allowed).toEqual({
      status: 'review_only',
      items: [{
        id: 'lesson_100_a1',
        approvalStatus: 'pending_review',
        authoritative: false,
        prompt: '이전 사례에서 빠진 사전 점검 항목을 원본 기록과 대조하세요.',
      }],
    });
    expect(JSON.stringify(allowed)).not.toContain('PRIVATE-CUSTOMER-FEEDBACK');
    expect(JSON.stringify(allowed)).not.toContain('PRIVATE-LESSON-BODY');

    const foreignProject = await store.projectLessonReview({
      tenantId, projectId: otherProjectId, actorId: otherActorId, product: 'HCI',
    });
    expect(foreignProject).toEqual({ status: 'review_only', items: [] });

    const unauthorized = await store.projectLessonReview({
      tenantId, projectId, actorId: deniedActorId, product: 'HCI',
    });
    expect(unauthorized).toEqual({ status: 'unavailable', items: [] });
  });
});
