import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { writeFileAtomicSync, type ProductCode } from '@sangfor/shared';
import type { RagDocumentChunk, RagIndex } from './rag-types.js';
import {
  parseBoundaryRagShardLineV1,
  parseBoundaryRagShardManifestV1,
} from './runtime-boundaries.js';

export interface RagIndexStore {
  readonly kind: 'json-file' | 'external';
  load(indexPath?: string): RagIndex;
  save(index: RagIndex, indexPath?: string): void;
}

export class JsonRagIndexStore implements RagIndexStore {
  readonly kind = 'json-file' as const;

  constructor(
    private readonly loadFn: (indexPath?: string) => RagIndex,
    private readonly saveFn: (index: RagIndex, indexPath?: string) => void,
  ) {}

  load(indexPath?: string): RagIndex {
    return this.loadFn(indexPath);
  }

  save(index: RagIndex, indexPath?: string): void {
    this.saveFn(index, indexPath);
  }
}

export interface StorageMigrationPlan {
  from: 'json-file';
  to: 'sharded-jsonl' | 'sqlite-vec' | 'lancedb';
  reason: string;
  requiresFreshBuild: boolean;
}

export function recommendStorageMigration(chunkCount: number, indexBytes?: number): StorageMigrationPlan | null {
  if (chunkCount < 50_000 && (indexBytes ?? 0) < 200_000_000) return null;
  return {
    from: 'json-file',
    to: 'sqlite-vec',
    reason: 'RAG index has crossed the JSON scan threshold; benchmark sqlite-vec against sharded JSONL and LanceDB before cutover.',
    requiresFreshBuild: true
  };
}

export interface ShardedJsonlManifest {
  schemaVersion: 1;
  source: 'rag-index-v2';
  updatedAt: string;
  chunkCount: number;
  sourcePositions?: number[];
  shards: Array<{ product: string; file: string; chunkCount: number }>;
}

const shardManifestCache = new Map<string, { readonly fingerprint: string; readonly manifest: ShardedJsonlManifest }>();
const shardFileCache = new Map<string, { readonly fingerprint: string; readonly chunks: readonly RagDocumentChunk[] }>();

export function invalidateShardedRagCache(dirPath: string): void {
  const normalizedDir = resolve(dirPath);
  shardManifestCache.delete(join(normalizedDir, 'manifest.json'));
  const prefix = normalizedDir.endsWith('/') ? normalizedDir : `${normalizedDir}/`;
  for (const key of shardFileCache.keys()) {
    if (key.startsWith(prefix)) shardFileCache.delete(key);
  }
}

function shardFileName(product: string): string {
  return `${product.toLowerCase().replace(/[^a-z0-9_-]+/g, '_')}.jsonl`;
}

function regularFileFingerprint(path: string): string {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile()) throw new Error(`RAG_INDEX_CORRUPT: ${path}`);
  return `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.ino}`;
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

function loadShardManifestCached(dirPath: string): ShardedJsonlManifest {
  const manifestPath = join(resolve(dirPath), 'manifest.json');
  let fingerprint: string;
  try {
    fingerprint = regularFileFingerprint(manifestPath);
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

function loadShardFileCached(
  dirPath: string,
  shard: { readonly product: string; readonly file: string; readonly chunkCount: number },
): readonly RagDocumentChunk[] {
  const normalizedDir = resolve(dirPath);
  assertSafeShardFileName(shard.file, normalizedDir);
  const shardPath = join(normalizedDir, shard.file);
  let fingerprint: string;
  try {
    fingerprint = regularFileFingerprint(shardPath);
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

export function saveShardedJsonlIndex(index: RagIndex, outputDir: string): ShardedJsonlManifest {
  mkdirSync(outputDir, { recursive: true });
  const groups = new Map<string, number[]>();
  for (const [position, chunk] of index.chunks.entries()) {
    const existing = groups.get(chunk.product) ?? [];
    existing.push(position);
    groups.set(chunk.product, existing);
  }
  const sourcePositions: number[] = [];
  const shards = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([product, positions]) => {
    const file = shardFileName(product);
    const body = positions.map((position) => {
      sourcePositions.push(position);
      return JSON.stringify(index.chunks[position]);
    }).join('\n');
    writeFileAtomicSync(join(outputDir, file), `${body}\n`);
    return { product, file, chunkCount: positions.length };
  });
  const manifest: ShardedJsonlManifest = {
    schemaVersion: 1,
    source: 'rag-index-v2',
    updatedAt: index.updatedAt,
    chunkCount: index.chunks.length,
    sourcePositions,
    shards
  };
  writeFileAtomicSync(join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  invalidateShardedRagCache(outputDir);
  return manifest;
}

function restoreSourceOrder(chunks: RagDocumentChunk[], manifest: ShardedJsonlManifest): RagDocumentChunk[] {
  // Older manifests only recorded shard order.
  if (!manifest.sourcePositions) return chunks;
  if (chunks.length !== manifest.chunkCount) throw new Error('RAG_INDEX_CORRUPT: chunk count mismatch');
  const ordered: RagDocumentChunk[] = [];
  for (const [offset, position] of manifest.sourcePositions.entries()) {
    ordered[position] = chunks[offset]!;
  }
  return ordered;
}

export function loadShardedJsonlPartition(inputDir: string, product?: ProductCode): RagIndex {
  const manifest = loadShardManifestCached(inputDir);
  const selected = product
    ? manifest.shards.filter((shard) => shard.product === product)
    : manifest.shards;
  const chunks: RagDocumentChunk[] = [];
  const seenIds = new Set<string>();
  for (const shard of selected) {
    for (const chunk of loadShardFileCached(inputDir, shard)) {
      if (seenIds.has(chunk.id)) {
        throw new Error(`RAG_INDEX_CORRUPT: ${join(inputDir, shard.file)}`);
      }
      seenIds.add(chunk.id);
      chunks.push(chunk);
    }
  }
  return {
    version: 2,
    updatedAt: manifest.updatedAt,
    chunks: product ? chunks : restoreSourceOrder(chunks, manifest),
  };
}

export function loadShardedJsonlIndex(inputDir: string): RagIndex {
  const manifestPath = join(inputDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`Missing sharded RAG manifest: ${manifestPath}`);
  return loadShardedJsonlPartition(inputDir);
}

export function listShardedJsonlProducts(inputDir: string): string[] {
  if (!existsSync(inputDir)) return [];
  return readdirSync(inputDir)
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => name.replace(/\.jsonl$/, '').toUpperCase())
    .sort();
}
