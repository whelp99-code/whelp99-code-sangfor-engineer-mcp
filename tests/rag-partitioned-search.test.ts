import { mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hashEmbedding,
  ingestDocument,
  loadRagIndex,
  loadRagPartition,
  normalizeRetrievalQuery,
  ragSearch,
  ragSearchSync,
  removeRagDocument,
  resetEmbeddingProviderCache,
  saveRagIndex,
  saveShardedJsonlIndex,
  type RagDocumentChunk,
  type RagIndex,
} from '../packages/sangfor-rag/src/index.js';
import { resolveEmbeddingSpace } from '../packages/sangfor-rag/src/embedding-space.js';
import { distinctSources, hasRetrievalEvidence, rankHybrid } from '../packages/sangfor-rag/src/rag-ranking.js';

function makeChunk(input: {
  id: string;
  product: RagDocumentChunk['product'];
  title: string;
  text: string;
  filePath: string;
  version?: string;
  sourceType?: RagDocumentChunk['sourceType'];
  trustLevel?: RagDocumentChunk['trustLevel'];
}): RagDocumentChunk {
  const vector = hashEmbedding(`${input.title}\n${input.text}`);
  return {
    id: input.id,
    sourceType: input.sourceType ?? 'manual',
    product: input.product,
    version: input.version ?? '6.9.0',
    title: input.title,
    section: 'chunk-1',
    text: input.text,
    trustLevel: input.trustLevel ?? 'official',
    vector,
    contentHash: `hash-${input.id}`,
    filePath: input.filePath,
    embeddingBackend: 'hash',
    embeddingModel: 'hash',
    vectorDims: vector.length,
    embeddingSpace: resolveEmbeddingSpace('hash', vector.length, 'hash'),
  };
}

function buildMultiProductIndex(): RagIndex {
  const chunks: RagDocumentChunk[] = [
    makeChunk({
      id: 'hci_1',
      product: 'HCI_SCP',
      title: 'HCI Storage Multipath and FC Datastore Offline Recovery',
      text: 'Verify HBA fabric login, multipath active paths, and SAN LUN visibility before reconnecting an offline FC datastore.',
      filePath: 'docs/hci-fc-multipath.md',
      version: '6.9.0',
    }),
    makeChunk({
      id: 'hci_2',
      product: 'HCI_SCP',
      title: 'HCI Physical NIC Rate Drop Checklist',
      text: 'Compare negotiated speed against port capability and switch transceiver counters when a physical interface downshifts.',
      filePath: 'docs/hci-nic-rate.md',
      version: '6.9.0',
    }),
    makeChunk({
      id: 'hci_3',
      product: 'HCI_SCP',
      title: 'HCI PSU Redundancy Loss Diagnostics',
      text: 'Check BMC sensor status, PDU power feed, and slot seating when only one power supply module reports active.',
      filePath: 'docs/hci-psu.md',
      version: '6.8.0',
    }),
    makeChunk({
      id: 'iag_1',
      product: 'IAG',
      title: 'IAG 802.1X RADIUS Authentication Timeout',
      text: 'Check RADIUS shared secret, UDP 1812 reachability, and EAP method alignment when 802.1X endpoints fail authentication.',
      filePath: 'docs/iag-radius.md',
      version: '13.0.95',
    }),
    makeChunk({
      id: 'iag_2',
      product: 'IAG',
      title: 'IAG Internet Access Policy Exception',
      text: 'Scope URL category allowlists to a dedicated user group and verify policy priority ordering.',
      filePath: 'docs/iag-policy.md',
      version: '13.0.95',
      sourceType: 'wiki',
      trustLevel: 'internal',
    }),
    makeChunk({
      id: 'epp_1',
      product: 'ENDPOINT_SECURE',
      title: 'Endpoint Secure Agent Heartbeat Disconnected',
      text: 'Confirm TCP 443 and manager certificate trust when endpoint agents stop reporting heartbeats.',
      filePath: 'docs/epp-heartbeat.md',
      version: '3.5.39',
    }),
    makeChunk({
      id: 'ndr_1',
      product: 'NDR',
      title: 'NDR SPAN Mirror Port Packet Drop Inspection',
      text: 'Inspect switch SPAN oversubscription and capture NIC ring buffer drops on the sensor.',
      filePath: 'docs/ndr-span.md',
      version: '3.0.65',
    }),
  ];
  return {
    version: 2,
    updatedAt: '2026-12-20T00:00:00.000Z',
    chunks,
  };
}

function bruteForceBaseline(index: RagIndex, query: string, options: {
  product?: RagDocumentChunk['product'];
  version?: string;
  sourceType?: RagDocumentChunk['sourceType'];
  trustLevel?: RagDocumentChunk['trustLevel'];
  limit?: number;
}) {
  const normalizedQuery = normalizeRetrievalQuery(query);
  const queryVector = hashEmbedding(normalizedQuery);
  const space = resolveEmbeddingSpace('hash', queryVector.length, 'hash');
  const filtered = index.chunks
    .filter((chunk) => !chunk.tenantId && !chunk.projectId)
    .filter((chunk) => !options.product || chunk.product === options.product)
    .filter((chunk) => !options.version || chunk.version === options.version)
    .filter((chunk) => !options.sourceType || chunk.sourceType === options.sourceType)
    .filter((chunk) => !options.trustLevel || chunk.trustLevel === options.trustLevel)
    .filter((chunk) => chunk.trustLevel !== 'customer');
  return distinctSources(
    rankHybrid(filtered, queryVector, normalizedQuery, space)
      .filter(hasRetrievalEvidence)
      .sort((left, right) => right.score - left.score),
    options.limit ?? 8,
  );
}

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rag-partitioned-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetEmbeddingProviderCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('partitioned RAG index backing ragSearch (tech-debt #5)', () => {
  it('achieves 100% recall, rank-order, and score parity against brute-force baseline across JSON and sharded JSONL partitions', async () => {
    vi.stubEnv('SANGFOR_EMBEDDING_PROVIDER', 'hash');
    vi.stubEnv('SANGFOR_MIMO_RERANK_ENABLED', '0');
    resetEmbeddingProviderCache();

    const dir = makeTempDir();
    const jsonPath = join(dir, 'index.json');
    const shardDir = join(dir, 'shards');
    const index = buildMultiProductIndex();
    saveRagIndex(index, jsonPath);
    saveShardedJsonlIndex(index, shardDir);

    const cases = [
      { query: 'offline FC datastore multipath SAN LUN', product: 'HCI_SCP' as const },
      { query: 'physical NIC negotiated speed downshift', product: 'HCI_SCP' as const, version: '6.9.0' },
      { query: '802.1X RADIUS timeout UDP 1812', product: 'IAG' as const },
      { query: 'URL category allowlist policy priority', product: 'IAG' as const, sourceType: 'wiki' as const, trustLevel: 'internal' as const },
      { query: 'SPAN mirror port packet drop sensor', product: 'NDR' as const },
      { query: 'multipath RADIUS heartbeat packet drop', product: undefined },
    ];

    for (const fusion of ['linear', 'rrf'] as const) {
      vi.stubEnv('SANGFOR_RAG_FUSION', fusion);
      for (const testCase of cases) {
        const baseline = bruteForceBaseline(index, testCase.query, testCase);
        const fromJsonAsync = await ragSearch({ ...testCase, indexPath: jsonPath });
        const fromShardsAsync = await ragSearch({ ...testCase, indexPath: shardDir });
        const fromJsonSync = ragSearchSync({ ...testCase, indexPath: jsonPath });
        const fromShardsSync = ragSearchSync({ ...testCase, indexPath: shardDir });

        const expectedIds = baseline.map((hit) => hit.id);
        expect(expectedIds.length).toBeGreaterThan(0);
        expect(fromJsonAsync.map((hit) => hit.id)).toEqual(expectedIds);
        expect(fromShardsAsync.map((hit) => hit.id)).toEqual(expectedIds);
        expect(fromJsonSync.map((hit) => hit.id)).toEqual(expectedIds);
        expect(fromShardsSync.map((hit) => hit.id)).toEqual(expectedIds);

        for (let i = 0; i < baseline.length; i += 1) {
          expect(fromShardsAsync[i]?.score).toBeCloseTo(baseline[i].score, 6);
          expect(fromJsonAsync[i]?.score).toBeCloseTo(baseline[i].score, 6);
          expect(fromShardsSync[i]?.score).toBeCloseTo(baseline[i].score, 6);
          expect(fromJsonSync[i]?.score).toBeCloseTo(baseline[i].score, 6);
        }
      }
    }
  });

  it('preserves interleaved product order at a tied top-K cutoff', async () => {
    vi.stubEnv('SANGFOR_EMBEDDING_PROVIDER', 'hash');
    vi.stubEnv('SANGFOR_MIMO_RERANK_ENABLED', '0');
    resetEmbeddingProviderCache();
    const index = buildMultiProductIndex();
    const chunk = index.chunks[0]!;
    index.chunks = [
      { ...chunk, product: 'NDR', id: 'first', contentHash: 'hash-first', filePath: 'first.md' },
      chunk,
      { ...chunk, product: 'NDR', id: 'last', contentHash: 'hash-last', filePath: 'last.md' },
    ];
    const dir = makeTempDir();
    const json = join(dir, 'index.json');
    const shards = join(dir, 'shards');
    saveRagIndex(index, json);
    saveShardedJsonlIndex(index, shards);
    for (const fusion of ['linear', 'rrf']) {
      vi.stubEnv('SANGFOR_RAG_FUSION', fusion);
      const query = { query: 'offline FC datastore', limit: 2 };
      const expected = ragSearchSync({ ...query, indexPath: json });
      expect(expected.map((hit) => hit.id)).toEqual(['first', chunk.id]);
      expect(ragSearchSync({ ...query, indexPath: shards })).toEqual(expected);
      expect(await ragSearch({ ...query, indexPath: shards })).toEqual(expected);
    }
  });

  it('prunes unrelated product shards and fails closed on truncated counts, product mismatches, duplicate IDs, symlinks, and postgres authority mode', async () => {
    vi.stubEnv('SANGFOR_EMBEDDING_PROVIDER', 'hash');
    vi.stubEnv('SANGFOR_MIMO_RERANK_ENABLED', '0');
    resetEmbeddingProviderCache();

    const dir = makeTempDir();
    const shardDir = join(dir, 'shards');
    const index = buildMultiProductIndex();
    saveShardedJsonlIndex(index, shardDir);

    // Corrupt an unrelated product shard (NDR) — querying HCI_SCP must NEVER read it
    writeFileSync(join(shardDir, 'ndr.jsonl'), '{corrupt-json-line\n');
    const hciHits = await ragSearch({
      query: 'offline FC datastore multipath',
      product: 'HCI_SCP',
      indexPath: shardDir,
    });
    expect(hciHits.map((hit) => hit.id)).toEqual(['hci_1']);
    expect(loadRagPartition(shardDir, 'HCI_SCP').chunks).toHaveLength(3);

    // Querying the corrupted product shard itself (or unscoped full load) must fail closed
    await expect(ragSearch({ query: 'SPAN packet drop', product: 'NDR', indexPath: shardDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');
    expect(() => loadRagIndex(shardDir)).toThrow('RAG_INDEX_CORRUPT');

    // Truncated shard (chunkCount mismatch: manifest expects 3 HCI_SCP chunks, file has 1)
    const truncatedDir = makeTempDir();
    saveShardedJsonlIndex(index, truncatedDir);
    writeFileSync(join(truncatedDir, 'hci_scp.jsonl'), `${JSON.stringify(index.chunks[0])}\n`);
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: truncatedDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');

    // Product mismatch inside shard (IAG chunk placed in hci_scp.jsonl with matching count=1)
    const mismatchDir = makeTempDir();
    const singleHci = { ...index, chunks: [index.chunks[0]] };
    saveShardedJsonlIndex(singleHci, mismatchDir);
    writeFileSync(join(mismatchDir, 'hci_scp.jsonl'), `${JSON.stringify(index.chunks[3])}\n`);
    await expect(ragSearch({ query: 'RADIUS', product: 'HCI_SCP', indexPath: mismatchDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');

    // Duplicate chunk IDs inside shard
    const dupDir = makeTempDir();
    const twoHci = { ...index, chunks: [index.chunks[0], index.chunks[1]] };
    saveShardedJsonlIndex(twoHci, dupDir);
    writeFileSync(
      join(dupDir, 'hci_scp.jsonl'),
      `${JSON.stringify(index.chunks[0])}\n${JSON.stringify(index.chunks[0])}\n`,
    );
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: dupDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');

    // Symlink shard inside directory must fail closed
    const symlinkDir = makeTempDir();
    saveShardedJsonlIndex(singleHci, symlinkDir);
    const outsideFile = join(dir, 'outside.jsonl');
    writeFileSync(outsideFile, `${JSON.stringify(index.chunks[0])}\n`);
    unlinkSync(join(symlinkDir, 'hci_scp.jsonl'));
    symlinkSync(outsideFile, join(symlinkDir, 'hci_scp.jsonl'));
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: symlinkDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');

    // Path traversal in manifest and missing manifest must fail closed
    const traversalDir = makeTempDir();
    writeFileSync(join(traversalDir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1,
      source: 'rag-index-v2',
      updatedAt: '2026-12-20T00:00:00.000Z',
      chunkCount: 1,
      shards: [{ product: 'HCI_SCP', file: '../escape.jsonl', chunkCount: 1 }],
    }));
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: traversalDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');
    unlinkSync(join(traversalDir, 'manifest.json'));
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: traversalDir }))
      .rejects.toThrow('RAG_INDEX_CORRUPT');

    // Superseded postgres authority mode refuses sharded local directories too
    vi.stubEnv('SANGFOR_BLRO_AUTHORITY_STORE', 'postgres');
    await expect(ragSearch({ query: 'multipath', product: 'HCI_SCP', indexPath: shardDir }))
      .rejects.toThrow('JM_LOCAL_RAG_INDEX_SUPERSEDED');
  });

  it('invalidates caches on fast rewrites, isolates JSON partition callers from cache mutation, and refuses write APIs on sharded directories without leaking tmp files', async () => {
    vi.stubEnv('SANGFOR_EMBEDDING_PROVIDER', 'hash');
    vi.stubEnv('SANGFOR_MIMO_RERANK_ENABLED', '0');
    resetEmbeddingProviderCache();

    const dir = makeTempDir();
    const jsonPath = join(dir, 'index.json');
    const shardDir = join(dir, 'shards');
    const index = buildMultiProductIndex();
    saveRagIndex(index, jsonPath);
    saveShardedJsonlIndex(index, shardDir);

    // Mutating returned JSON partition array must not pollute cache
    const partA = loadRagPartition(jsonPath, 'HCI_SCP');
    partA.chunks.pop();
    expect(loadRagPartition(jsonPath, 'HCI_SCP').chunks).toHaveLength(3);

    // Rewriting JSON index refreshes WeakMap partition immediately
    const reduced = { ...index, chunks: index.chunks.filter((chunk) => chunk.id !== 'hci_3') };
    saveRagIndex(reduced, jsonPath);
    expect(loadRagPartition(jsonPath, 'HCI_SCP').chunks).toHaveLength(2);

    // Fast rewrite of sharded directory refreshes cached manifest & shards immediately
    expect(loadRagPartition(shardDir, 'HCI_SCP').chunks).toHaveLength(3);
    saveShardedJsonlIndex(reduced, shardDir);
    expect(loadRagPartition(shardDir, 'HCI_SCP').chunks).toHaveLength(2);

    // Write APIs targeting a sharded directory fail closed before creating any temp files
    const docPath = join(dir, 'sample.md');
    writeFileSync(docPath, '# HCI test doc\nMultipath verification steps.\n');
    expect(() => saveRagIndex(reduced, shardDir)).toThrow('RAG_SHARDED_INDEX_READ_ONLY');
    await expect(ingestDocument({ filePath: docPath, product: 'HCI_SCP', indexPath: shardDir }))
      .rejects.toThrow('RAG_SHARDED_INDEX_READ_ONLY');
    expect(() => removeRagDocument('docs/hci-psu.md', shardDir)).toThrow('RAG_SHARDED_INDEX_READ_ONLY');

    // No orphaned .tmp files leaked next to or inside shardDir
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(readdirSync(shardDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
