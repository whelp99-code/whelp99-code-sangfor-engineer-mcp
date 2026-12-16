import { testFileLocalWriteAuthority, testLocalWriteAuthority } from './helpers/local-write-authority.js';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync as mkdtempLl, rmSync as rmLl } from 'node:fs';
import { tmpdir as tmpdirLl } from 'node:os';
import { join as joinLl } from 'node:path';
import { analyzeProject, generateConfigPlan, validateConfigPlan } from '../packages/sangfor-planner/src/index.js';
import { requiresApprovalForText } from '../packages/sangfor-approval/src/index.js';
import { startOperatorSession, executeConsoleAction } from '../packages/sangfor-operator/src/index.js';
import { submitFeedback, extractLesson } from '../packages/sangfor-feedback/src/index.js';
import { proposeWikiUpdate, applyWikiUpdate, approveWikiUpdate, mintWikiApproval } from '../packages/sangfor-wiki/src/index.js';
import { runPlannerEval } from '../packages/sangfor-evals/src/index.js';

const savedLlEnv = { ...process.env };
let llRoot: string;
beforeEach(() => {
  llRoot = mkdtempLl(joinLl(tmpdirLl(), 'planner-ll-'));
  process.env.SANGFOR_FEEDBACK_ROOT = joinLl(llRoot, 'feedback');
  process.env.SANGFOR_EVALS_ROOT = joinLl(llRoot, 'evals');
  process.env.SANGFOR_WIKI_ROOT = joinLl(llRoot, 'wiki');
});
afterEach(() => {
  process.env = { ...savedLlEnv };
  rmLl(llRoot, { recursive: true, force: true });
});

describe('Sangfor Engineer MCP MVP', () => {
  it('detects HCI project and missing inputs', () => {
    const analysis = analyzeProject({ customerName: 'Test', product: 'HCI', environment: { nodeCount: 3 } });
    expect(analysis.detectedProduct).toBe('HCI');
    expect(analysis.missingInputs).toContain('managementNetwork');
  });

  it('infers project type from explicit type or requirement text without metadata false positives', () => {
    expect(analyzeProject({
      customerName: 'Test',
      product: 'HCI',
      projectType: 'deployment',
      requirements: ['DR failover rehearsal'],
    }).projectType).toBe('deployment');

    for (const [requirements, projectType] of [
      [['가상머신 이관'], 'migration'],
      [['재해 복구 계획'], 'dr'],
      [['운영 모니터링'], 'monitoring'],
      [['접근 정책 설계'], 'policy_design'],
      [['장애 원인 조사'], 'troubleshooting'],
      [['VMware migration'], 'migration'],
      [['disaster recovery'], 'dr'],
      [['monitoring'], 'monitoring'],
      [['policy design'], 'policy_design'],
      [['troubleshooting'], 'troubleshooting'],
    ] as const) {
      expect(analyzeProject({ customerName: 'Test', product: 'HCI', requirements: [...requirements] }).projectType).toBe(projectType);
    }

    expect(analyzeProject({
      customerName: 'Test',
      product: 'NDR',
      requirements: ['NDR event collection monitoring'],
    }).projectType).toBe('monitoring');
    expect(analyzeProject({
      customerName: 'Test',
      product: 'HCI',
      environment: { storageAddress: 'private' },
    }).projectType).toBe('deployment');
  });

  it('generates valid HCI plan with MTU precheck', () => {
    const plan = generateConfigPlan({ customerName: 'Test', product: 'HCI', environment: { nodeCount: 3 }, requirements: ['VMware migration'] });
    expect(validateConfigPlan(plan).ok).toBe(true);
    expect(JSON.stringify(plan).toLowerCase()).toContain('mtu');
    expect(runPlannerEval(plan).ok).toBe(true);
  });

  it('requires approval for Apply action', () => {
    expect(requiresApprovalForText('Apply network configuration').required).toBe(true);
  });

  it('blocks non-dry-run dangerous console action', () => {
    const session = startOperatorSession({ product: 'HCI' });
    const result = executeConsoleAction(session.id, { type: 'click', target: 'Apply', dryRun: false });
    expect(result.ok).toBe(false);
    expect(result.approvalRequired).toBe(true);
  });

  it('never fabricates an "Executed" claim on the mock console for a non-dry-run action', () => {
    const session = startOperatorSession({ product: 'HCI' });
    const result = executeConsoleAction(session.id, { type: 'click', target: 'benign-toggle', dryRun: false });
    expect(result.ok).toBe(false);
    expect(result.message ?? '').not.toMatch(/^Executed/);
  });

  it('blocks wiki apply before approval', async () => {
    const p = await proposeWikiUpdate({ lessonTitle: 'Test lesson', lessonBody: 'Body' }, testLocalWriteAuthority('wiki_proposals'));
    await expect(async () => await applyWikiUpdate(p.id, testLocalWriteAuthority('wiki_proposals'))).rejects.toThrow();
    process.env.SANGFOR_WIKI_APPROVAL_SECRET = 'test-wiki-secret';
    await approveWikiUpdate(p.id, 'approved', { token: mintWikiApproval(p.id) }, testLocalWriteAuthority('wiki_proposals'));
    expect((await applyWikiUpdate(p.id, testLocalWriteAuthority('wiki_proposals'))).status).toBe('applied');
  });

  it('converts feedback to lesson', async () => {
    const feedback = await submitFeedback({ product: 'HCI', feedbackType: 'missing_precheck', severity: 'medium', feedbackText: 'MTU precheck missing', sourceRole: 'engineer' }, testLocalWriteAuthority('feedback_lessons'));
    const lesson = await extractLesson(feedback.id, testLocalWriteAuthority('feedback_lessons'));
    expect(lesson.feedbackId).toBe(feedback.id);
  });
});

import { writeFileSync, mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ingestDocument, ragSearchSync } from '../packages/sangfor-rag/src/index.js';
import { applyObsidianWikiUpdate } from '../packages/sangfor-wiki/src/index.js';
import { createFineTuneDataset, validateFineTuneDataset, createFineTuneJobSpec } from '../packages/sangfor-finetune/src/index.js';

describe('Included real integration surfaces', () => {
  it('ingests text/markdown into a real local RAG index and searches it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sangfor-rag-'));
    const docPath = join(dir, 'hci.md');
    const indexPath = join(dir, 'index.json');
    writeFileSync(docPath, '# HCI Guide\n\nStorage network MTU must be validated before cluster initialization.');
    const result = await ingestDocument({ filePath: docPath, product: 'HCI', indexPath });
    expect(result.chunkCount).toBeGreaterThan(0);
    const hits = ragSearchSync({ product: 'HCI', query: 'storage MTU cluster', indexPath });
    expect(hits[0].text.toLowerCase()).toContain('mtu');
  });

  it('writes approved proposal to an Obsidian vault path', async () => {
    const vaultPath = mkdtempSync(join(tmpdir(), 'obsidian-'));
    const p = await proposeWikiUpdate({ lessonTitle: 'HCI rollback lesson', lessonBody: 'Always keep rollback window.', targetPage: 'Sangfor/HCI/Lessons.md', adapter: 'obsidian' }, testLocalWriteAuthority('wiki_proposals'));
    process.env.SANGFOR_WIKI_APPROVAL_SECRET = 'test-wiki-secret';
    await approveWikiUpdate(p.id, 'approved', { token: mintWikiApproval(p.id) }, testLocalWriteAuthority('wiki_proposals'));
    await applyObsidianWikiUpdate({
      proposalId: p.id, vaultPath,
      proposalAuthority: testLocalWriteAuthority('wiki_proposals'),
      adapterAuthority: testLocalWriteAuthority('wiki_proposals', vaultPath),
    });
    const notePath = join(vaultPath, 'Sangfor/HCI/Lessons.md');
    expect(existsSync(notePath)).toBe(true);
    expect(readFileSync(notePath, 'utf8')).toContain('HCI rollback lesson');
  });

  it('creates and validates fine-tune dataset manifest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ft-'));
    const datasetPath = join(dir, 'dataset.jsonl');
    const dataset = createFineTuneDataset({
      product: 'HCI',
      taskType: 'config_planning',
      outputPath: datasetPath,
      examples: [{ input: 'Create HCI 3-node plan', expectedOutput: 'Include precheck, rollback, validation, and approval gates.' }]
    });
    expect(dataset.count).toBe(1);
    expect(validateFineTuneDataset(dataset.path).ok).toBe(true);
    expect(createFineTuneJobSpec({ datasetPath: dataset.path, product: 'HCI', taskType: 'config_planning' }).status).toBe('ready_for_review');
  });

  it('flags a sensitive topic in any form but does not flag an innocent substring', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ft-sensitive-'));
    const build = (expectedOutput: string) => createFineTuneDataset({
      product: 'HCI',
      taskType: 'config_planning',
      outputPath: join(dir, `${Buffer.from(expectedOutput).toString('hex').slice(0, 16)}.jsonl`),
      examples: [{ input: 'Summarize the change', expectedOutput }]
    }).path;

    // "footprint" contains "otp" — a boundary-less validator used to reject it and
    // fail an otherwise clean corpus at the final gate.
    expect(validateFineTuneDataset(build('Reduced data center footprint after consolidation.')).ok).toBe(true);
    // Plurals must still fail closed.
    expect(validateFineTuneDataset(build('Rotate the admin passwords on every node.')).ok).toBe(false);
    expect(validateFineTuneDataset(build('Import the license keys before adding a node.')).ok).toBe(false);
  });
});
