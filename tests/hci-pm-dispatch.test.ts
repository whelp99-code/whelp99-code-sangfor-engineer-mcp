import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchToolCall } from '../apps/mcp-server/src/mcp-runtime.js';
import { listTools } from '../apps/mcp-server/src/tool-registry.js';
import { createToolRuntime } from '../apps/mcp-server/src/tool-validation.js';

const TOOL_NAME = 'sangfor_hci_review_evidence';
const REPLAY_DIR = 'SANGFOR_HCI_PM_REPLAY_DIR';

const REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['targetId'],
  properties: {
    targetId: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      pattern: '^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$',
    },
  },
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('HCI replay review dispatch boundary', () => {
  it('withholds the call when no replay directory is configured', async () => {
    vi.stubEnv(REPLAY_DIR, undefined);
    const result = await dispatchToolCall(TOOL_NAME, { targetId: 'cluster-a' });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({
      targetId: 'cluster-a',
      disposition: 'withheld',
      reason: 'no-dispatch',
      inventory: null,
      pass: false,
      actions: [],
      liveProof: false,
      fieldAccepted: false,
      approvalGranted: false,
      sourceKind: 'provided',
      mutationDispatchCount: 0,
    });
  });

  it('does not dispatch credentials, paths, or urls and accepts only a bounded slug', async () => {
    const listed = listTools().find(({ name }) => name === TOOL_NAME);
    const targetSchema = (listed?.inputSchema.properties as Record<string, unknown> | undefined)?.targetId;
    expect(listed?.inputSchema).toEqual(REVIEW_SCHEMA);
    expect(listed?.inputSchema).not.toHaveProperty('default');
    expect(targetSchema).not.toHaveProperty('default');
    const handler = vi.fn(() => ({ mutationPerformed: true }));
    const runtime = createToolRuntime([[TOOL_NAME, {
      description: listed?.description ?? 'review',
      inputSchema: listed?.inputSchema ?? {},
      handler,
    }]]);
    const refused = [
      { targetId: 'cluster-a', ['password']: 'release-secret' },
      { targetId: 'a'.repeat(65) },
      { targetId: 'cluster-a', path: '/tmp/snapshot.json' },
      { targetId: 'cluster-a', url: 'http://example.invalid/snapshot' },
      { targetId: '../etc/passwd' },
      { targetId: 'http://example.invalid' },
      {},
    ];
    for (const args of refused) {
      const result = await dispatchToolCall(TOOL_NAME, args, runtime);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain('release-secret');
    }
    expect(handler).not.toHaveBeenCalled();
    const accepted = await dispatchToolCall(TOOL_NAME, { targetId: 'cluster-a' }, runtime);
    expect(accepted.isError).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ targetId: 'cluster-a' });
  });
});
