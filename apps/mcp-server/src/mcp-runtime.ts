import { getPrompt, listPrompts } from './mcp-prompts.js';
import { listResources, readResource } from './mcp-resources.js';
import type { ToolRuntime } from './mcp-contracts.js';
import { listToolsForProfile, toolRuntime } from './tool-registry.js';
import { activeToolProfile, annotationsFor, isToolVisibleInProfile } from './tool-profile.js';
import type { JsonRpcRequest } from './runtime-boundaries.js';

export type { JsonRpcRequest } from './runtime-boundaries.js';

const DEFAULT_RESULT_MAX_CHARS = 100_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveResultMaxChars(): number {
  const raw = process.env.SANGFOR_MCP_RESULT_MAX_CHARS;
  if (raw === undefined) return DEFAULT_RESULT_MAX_CHARS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_RESULT_MAX_CHARS;
}

// Cap the tools/call payload: an unbounded chunk/log/atom dump can blow past
// a client's context budget. Caps on serialized char length — UTF-16 code units,
// not bytes, matching the SANGFOR_MCP_RESULT_MAX_CHARS name (independent of the
// disk-side cap in packages/sangfor-runs/run-store.ts's capResultJson — this one
// governs what actually crosses the MCP wire) and replaces BOTH content[0].text
// and structuredContent with the same truncation marker so a client can't read
// full detail from one field after the other was capped.
function capMcpResult(toolName: string, result: unknown): { result: unknown; text: string } {
  const text = JSON.stringify(result);
  const maxChars = resolveResultMaxChars();
  if (text.length <= maxChars) return { result, text };
  const capped = { truncated: true, tool: toolName, originalChars: text.length, hint: 'narrow the query or use pagination/cursor inputs' };
  return { result: capped, text: JSON.stringify(capped) };
}

// Handlers report a failed device query or a refusal as `{ error: '...' }`. That
// is a tool error on the wire, never a completed check.
function reportsError(raw: unknown): boolean {
  return isRecord(raw) && typeof raw['error'] === 'string' && raw['error'] !== '';
}

export async function dispatchToolCall(name: string, args: unknown, runtime: ToolRuntime = toolRuntime) {
  const tool = runtime.definition(name);
  if (tool === undefined) throw new Error(`Unknown tool: ${name}`);
  const profile = activeToolProfile();
  if (profile !== 'full' && !isToolVisibleInProfile({ annotations: annotationsFor(name, tool.description) }, profile)) {
    throw new Error(`Tool not available in profile '${profile}'; set SANGFOR_TOOL_PROFILE=full`);
  }
  const validation = runtime.validate(name, args);
  if (!validation.ok) {
    const structuredContent = {
      error: {
        code: 'INVALID_TOOL_ARGUMENTS',
        tool: name,
        issues: validation.issues,
      },
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
      isError: true,
    };
  }
  const raw = await tool.handler(args);
  const { result, text } = capMcpResult(name, raw);
  return { content: [{ type: 'text', text }], structuredContent: result, isError: reportsError(raw) };
}

export async function handle(req: JsonRpcRequest) {
  // MCP notifications have no response. Request-only methods must not dispatch
  // tools when an ID is absent; 0 and the empty string remain valid IDs.
  if (req.id === undefined) return undefined;
  try {
    const params = isRecord(req.params) ? req.params : {};
    if (req.method === 'initialize') {
      return { jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'sangfor-engineer-mcp', version: '0.1.0' }, capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } } } };
    }
    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id: req.id, result: { tools: listToolsForProfile() } };
    }
    if (req.method === 'resources/list') {
      return { jsonrpc: '2.0', id: req.id, result: { resources: listResources() } };
    }
    if (req.method === 'resources/read') {
      const uri = params['uri'];
      if (typeof uri !== 'string') throw new TypeError('resources/read requires a string uri');
      return { jsonrpc: '2.0', id: req.id, result: readResource(uri) };
    }
    if (req.method === 'prompts/list') {
      return { jsonrpc: '2.0', id: req.id, result: { prompts: listPrompts() } };
    }
    if (req.method === 'prompts/get') {
      const name = params['name'];
      const args = params['arguments'];
      if (typeof name !== 'string') throw new TypeError('prompts/get requires a string name');
      const promptArgs = isRecord(args) ? args : undefined;
      return { jsonrpc: '2.0', id: req.id, result: getPrompt(name, promptArgs) };
    }
    if (req.method === 'tools/call') {
      const name = params['name'];
      const args = params['arguments'];
      if (typeof name !== 'string') throw new TypeError('tools/call requires a string name');
      return { jsonrpc: '2.0', id: req.id, result: await dispatchToolCall(name, args) };
    }
    return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Method not found: ${req.method}` } };
  } catch (error) {
    return { jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: String(error instanceof Error ? error.message : error) }], isError: true } };
  }
}
