import { lstatSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resolveRepoData, type ProductCode } from '@sangfor/shared';
import type { StoredRagIndex } from './runtime-boundary-codecs.js';
import type { RagDocumentChunk, RagIndex } from './rag-types.js';
import type { ShardedJsonlManifest } from './storage.js';
import {
  parseBoundaryRagShardLineV1,
  parseBoundaryRagShardManifestV1,
} from './runtime-boundaries.js';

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
const shardManifestCache = new Map<string, { readonly fingerprint: string; readonly manifest: ShardedJsonlManifest }>();
const shardFileCache = new Map<string, { readonly fingerprint: string; readonly chunks: readonly RagDocumentChunk[] }>();

export function invalidateShardedRagCache(dirPath: string): void {
  shardManifestCache.delete(join(dirPath, 'manifest.json'));
  const prefix = dirPath.endsWith('/') ? dirPath : `${dirPath}/`;
  for (const key of shardFileCache.keys()) {
    if (key.startsWith(prefix)) shardFileCache.delete(key);
  }
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function fileFingerprint(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error(`RAG_INDEX_CORRUPT: ${path}`);
  return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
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

function loadShardManifestCached(dirPath: string): ShardedJsonlManifest {
  const manifestPath = join(dirPath, 'manifest.json');
  let fingerprint: string;
  try {
    fingerprint = fileFingerprint(manifestPath);
  } catch {
    shardManifestCache.delete(manifestPath);
    throw new Error(`RAG_INDEX_CORRUPT: ${manifestPath}`);
  }
  const cached = shardManifestCache.get(manifestPath);
  if (cached && cached.fingerprint === fingerprint) return cached.manifest;
  try {
    const manifest = parseBoundaryRagShardManifestV1(readFileSync(manifestPath, 'utf8'));
    shardManifestCache.set(manifestPath, { fingerprint, manifest });
    return manifest;
  } catch {
    shardManifestCache.delete(manifestPath);
    throw new Error(`RAG_INDEX_CORRUPT: ${manifestPath}`);
  }
}

function assertSafeShardFileName(fileName: string, dirPath: string): void {
  if (
    !fileName
    || basename(fileName) !== fileName
    || fileName.includes('..')
    || fileName.includes('/')
    || fileName.includes('\\')
    || !fileName.endsWith('.jsonl')
  ) {
    throw new Error(`RAG_INDEX_CORRUPT: ${join(dirPath, fileName)}`);
  }
}

function loadShardFileCached(
  dirPath: string,
  shard: { readonly product: string; readonly file: string; readonly chunkCount: number },
): readonly RagDocumentChunk[] {
  assertSafeShardFileName(shard.file, dirPath);
  const shardPath = join(dirPath, shard.file);
  let fingerprint: string;
  try {
    fingerprint = fileFingerprint(shardPath);
  } catch {
    shardFileCache.delete(shardPath);
    throw new Error(`RAG_INDEX_CORRUPT: ${shardPath}`);
  }
  const cached = shardFileCache.get(shardPath);
  if (cached && cached.fingerprint === fingerprint) {
    if (
      cached.chunks.length !== shard.chunkCount
      || cached.chunks.some((chunk) => chunk.product !== shard.product)
    ) {
      shardFileCache.delete(shardPath);
      throw new Error(`RAG_INDEX_CORRUPT: ${shardPath}`);
    }
    return cached.chunks;
  }
  try {
    const raw = readFileSync(shardPath, 'utf8');
    const chunks = raw
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => parseBoundaryRagShardLineV1(line));
    if (chunks.length !== shard.chunkCount) {
      throw new Error(`RAG_INDEX_CORRUPT: ${shardPath}`);
    }
    const seenIds = new Set<string>();
    for (const chunk of chunks) {
      if (chunk.product !== shard.product || seenIds.has(chunk.id)) {
        throw new Error(`RAG_INDEX_CORRUPT: ${shardPath}`);
      }
      seenIds.add(chunk.id);
    }
    shardFileCache.set(shardPath, { fingerprint, chunks });
    return chunks;
  } catch {
    shardFileCache.delete(shardPath);
    throw new Error(`RAG_INDEX_CORRUPT: ${shardPath}`);
  }
}

function loadShardedPartition(dirPath: string, product?: ProductCode): RagIndex {
  const manifest = loadShardManifestCached(dirPath);
  const selected = product
    ? manifest.shards.filter((shard) => shard.product === product)
    : manifest.shards;
  const chunks: RagDocumentChunk[] = [];
  const seenIds = new Set<string>();
  for (const shard of selected) {
    for (const chunk of loadShardFileCached(dirPath, shard)) {
      if (seenIds.has(chunk.id)) {
        throw new Error(`RAG_INDEX_CORRUPT: ${join(dirPath, shard.file)}`);
      }
      seenIds.add(chunk.id);
      chunks.push(chunk);
    }
  }
  return {
    version: 2,
    updatedAt: manifest.updatedAt,
    chunks,
  };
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
 *   only the requested product shard (fingerprinted by mtime/ctime/size/ino,
 *   rejecting symlinks, truncated counts, mismatched products, and duplicate IDs)
 *   and never opens unrelated shards.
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
    return loadShardedPartition(indexPath, product);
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
