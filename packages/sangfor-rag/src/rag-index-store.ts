import { readFileSync, statSync } from 'node:fs';
import { resolveRepoData, type ProductCode } from '@sangfor/shared';
import type { StoredRagIndex } from './runtime-boundary-codecs.js';
import type { RagDocumentChunk, RagIndex } from './rag-types.js';
import { loadShardedJsonlPartition } from './storage.js';

export const DEFAULT_INDEX_PATH = resolveRepoData('data/rag/index.json', 'SANGFOR_RAG_INDEX_PATH');

export function assertLocalRagAuthorityAllowed(_indexPath?: string): void {
  if (process.env.SANGFOR_BLRO_AUTHORITY_STORE === 'postgres') {
    throw new Error('JM_LOCAL_RAG_INDEX_SUPERSEDED: use BlroAuthorityStore');
  }
}

export type StoredRagChunk = Omit<RagDocumentChunk, 'vector'> & {
  readonly vector?: number[];
  readonly vectorB64?: string;
};

export function encodeVectorB64(vector: number[]): string {
  return Buffer.from(new Float32Array(vector).buffer).toString('base64');
}

function decodeVectorB64(value: string): number[] {
  const buffer = Buffer.from(value, 'base64');
  const copy = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return Array.from(new Float32Array(copy));
}

function hydrateStoredChunk(chunk: StoredRagChunk): RagDocumentChunk {
  if (Array.isArray(chunk.vector)) {
    const { vectorB64, ...rest } = chunk;
    return { ...rest, vector: chunk.vector };
  }
  const { vectorB64, ...rest } = chunk;
  return { ...rest, vector: vectorB64 ? decodeVectorB64(vectorB64) : [] };
}

export const ragIndexCache = new Map<string, { readonly mtimeMs: number; readonly index: RagIndex }>();
const productPartitionCache = new WeakMap<RagIndex, ReadonlyMap<ProductCode, readonly RagDocumentChunk[]>>();

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function productPartitionsFor(index: RagIndex): ReadonlyMap<ProductCode, readonly RagDocumentChunk[]> {
  const existing = productPartitionCache.get(index);
  if (existing) return existing;
  const grouped = new Map<ProductCode, RagDocumentChunk[]>();
  for (const chunk of index.chunks) {
    let bucket = grouped.get(chunk.product);
    if (!bucket) {
      bucket = [];
      grouped.set(chunk.product, bucket);
    }
    bucket.push(chunk);
  }
  productPartitionCache.set(index, grouped);
  return grouped;
}

export function assertWritableJsonIndexPath(indexPath: string): void {
  try {
    if (statSync(indexPath).isDirectory()) {
      throw new Error(`RAG_SHARDED_INDEX_READ_ONLY: ${indexPath}`);
    }
  } catch (error) {
    if (isMissingFileError(error)) return;
    throw error;
  }
}

export function loadRagIndexWithParser(
  indexPath: string,
  parse: (source: string) => StoredRagIndex,
): RagIndex {
  return loadRagPartitionWithParser(indexPath, parse);
}

/**
 * Loads either a single product partition or the full index.
 * - For a sharded JSONL directory (`manifest.json` + `<product>.jsonl`), reads
 *   only the requested product shard via `loadShardedJsonlPartition` and never
 *   opens unrelated shards.
 * - For a JSON index file, serves product partitions in O(1) from an mtime-cached
 *   per-product map without linearly scanning unrelated products.
 */
export function loadRagPartitionWithParser(
  indexPath: string,
  parse: (source: string) => StoredRagIndex,
  product?: ProductCode,
): RagIndex {
  assertLocalRagAuthorityAllowed(indexPath);
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(indexPath);
  } catch (error) {
    if (isMissingFileError(error)) {
      ragIndexCache.delete(indexPath);
      return { version: 1, chunks: [], updatedAt: new Date().toISOString() };
    }
    throw error;
  }
  if (stat.isDirectory()) {
    ragIndexCache.delete(indexPath);
    return loadShardedJsonlPartition(indexPath, product);
  }
  const cached = ragIndexCache.get(indexPath);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    if (!product) return cached.index;
    return { ...cached.index, chunks: [...(productPartitionsFor(cached.index).get(product) ?? [])] };
  }

  let raw: string;
  try {
    raw = readFileSync(indexPath, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      ragIndexCache.delete(indexPath);
      return { version: 1, chunks: [], updatedAt: new Date().toISOString() };
    }
    throw error;
  }
  let index: RagIndex;
  try {
    const parsed = parse(raw);
    index = { ...parsed, chunks: parsed.chunks.map(hydrateStoredChunk) };
  } catch {
    ragIndexCache.delete(indexPath);
    throw new Error(`RAG_INDEX_CORRUPT: ${indexPath}`);
  }
  ragIndexCache.set(indexPath, { mtimeMs: stat.mtimeMs, index });
  if (!product) return index;
  return { ...index, chunks: [...(productPartitionsFor(index).get(product) ?? [])] };
}
