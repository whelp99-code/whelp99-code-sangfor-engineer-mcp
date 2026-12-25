import type { EvaluateOptions, ObservedFact } from '../../../packages/sangfor-spec/src/index.js';

// The advisor tools evaluate what they collected in the same call, so a result
// is current evidence for at most this long.
export const ADVISOR_ASSESSMENT: EvaluateOptions = { mode: 'current', defaultMaxAgeSec: 900 };

// evaluateSpec() takes an observedKey->fact record; the client mappers return
// ConfigStateItem[] — attach the collection time so freshness is judged, not assumed.
export function toObservedRecord(items: Array<{ observedKey: string; value: unknown }>, collectedAt: string): Record<string, ObservedFact> {
  return Object.fromEntries(items.map((i) => [i.observedKey, {
    value: i.value, source: { collectedAt, collector: 'api', collectionStatus: 'complete' as const },
  }]));
}
