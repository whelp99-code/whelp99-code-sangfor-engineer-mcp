import { describe, expect, it } from 'vitest';
import contrasts from './fixtures/hci-field-recheck/contrast.json' with { type: 'json' };
import { suggestRca } from '../packages/sangfor-rca/src/index.js';

describe('suggestRca', () => {
  it.each([
    ['HCI_SCP', '스토리지 지연', 'hci_storage_heartbeat'],
    ['IAG', '인증에 실패합니다', 'iag_auth_fail'],
    ['Endpoint Secure', '단말 에이전트가 오프라인입니다', 'epp_agent_offline'],
    ['NDR', '로그 수집 중단', 'cc_event_source_down'],
  ])('ranks sourced Korean symptoms for %s', (product, symptom, caseId) => {
    expect(suggestRca(symptom, product).candidates[0]).toMatchObject({
      caseId, source: expect.stringMatching(/Manual/), checkSteps: expect.arrayContaining([expect.any(String)]),
    });
  });

  it('does not attribute an unrelated incident or simple inventory query to a Korean product term', () => {
    expect(suggestRca('클러스터 노드 목록 조회', 'HCI').candidates).toEqual([]);
    expect(suggestRca('스토리지 지연', 'IAG').candidates).toEqual([]);
  });
  it('returns ranked root-cause candidates with concrete check steps for a known symptom', () => {
    const r = suggestRca('EPP agent shows offline on many endpoints', 'EPP');
    expect(r.candidates.length).toBeGreaterThan(0);
    const top = r.candidates[0];
    expect(top.cause).toBeTruthy();
    expect(top.checkSteps.length).toBeGreaterThan(0);
    expect(top.source).toBeTruthy(); // grounded in a manual/wiki reference
  });

  it('filters by product (IAG auth symptom does not surface HCI storage causes)', () => {
    const r = suggestRca('users cannot authenticate, LDAP login failing', 'IAG');
    expect(r.candidates.some((c) => /auth|ldap|radius|bind/i.test(c.cause))).toBe(true);
    expect(r.candidates.every((c) => !/mtu|storage heartbeat/i.test(c.cause))).toBe(true);
  });

  it('returns an empty candidate list (never fabricates) for an unrelated symptom', () => {
    const r = suggestRca('the coffee machine is broken', 'EPP');
    expect(r.candidates.length).toBe(0);
  });
});

describe('suggestRca — red-team regressions (no substring fabrication)', () => {
  it('does NOT fabricate IAG auth causes from "ad" inside unrelated words (upload/download/load)', () => {
    for (const s of ['please upload the dashboard report', 'download the file', 'load balance across nodes', 'ready, headroom is fine']) {
      expect(suggestRca(s, 'IAG').candidates.length).toBe(0);
    }
  });
  it('does NOT fabricate HCI storage causes from "san"/"node" inside unrelated words', () => {
    expect(suggestRca('there are a thousand reasons', 'HCI').candidates.length).toBe(0);
  });
  it('returns empty (never throws) on missing/non-string symptom', () => {
    expect(suggestRca(undefined as any).candidates.length).toBe(0);
    expect(suggestRca('' as any).candidates.length).toBe(0);
  });
});

function caseIds(symptom: string, product?: string): string[] {
  return [...new Set(suggestRca(symptom, product).candidates.map((row) => row.caseId))].sort();
}

describe('suggestRca — HCI alert routing outside the frozen oracle', () => {
  it.each([
    ['only one PSU available, no redundancy', 'hci_psu_single'],
    ['only one PSU available, NIC rate-drop alert cleared', 'hci_psu_single'],
    ['physical NIC speed dropped and power warning cleared', 'hci_nic_rate'],
    ['physical NIC speed dropped, power redundancy is healthy', 'hci_nic_rate'],
    ['Storage is not unavailable and physical NIC speed dropped', 'hci_nic_rate'],
    ['Storage latency is high, NIC rate-drop alert cleared', 'hci_storage_heartbeat'],
    ['No PSU redundancy lost, storage latency is high', 'hci_storage_heartbeat'],
    ['power warning resolved, FC datastore offline', 'hci_storage_offline'],
    ['PSU has no redundancy', 'hci_psu_single'],
    ['Physical NIC negotiated at 1 Gbps on a 10 Gbps capable port, packet drops increasing', 'hci_nic_rate'],
    ['Physical interface rate drop with packet loss and drop counters rising', 'hci_nic_rate'],
  ])('retains independently reported HCI risk: %s', (symptom, id) => {
    expect(caseIds(symptom, 'HCI')).toEqual([id]);
  });

  it('preserves co-reported symptoms and rejects negated alerts', () => {
    expect(caseIds('storage latency high and datastore offline')).toEqual(['hci_storage_heartbeat', 'hci_storage_offline']);
    expect(caseIds('only one power module available; IAG LDAP login failing')).toEqual(['hci_psu_single', 'iag_auth_fail']);
    expect(caseIds('NIC negotiated speed is not lower than rated')).toEqual([]);
    expect(caseIds('전원 모듈 손실이 없음')).toEqual([]);
  });

  it('routes a 1-of-2 PSU loss without treating a cleared alert as active', () => {
    expect(caseIds('Storage latency is high; only one power module available', 'HCI')).toEqual(['hci_psu_single', 'hci_storage_heartbeat']);
    expect(caseIds('PSU redundancy lost, 1 of 2, BMC unread', 'HCI')).toEqual(['hci_psu_single']);
    expect(caseIds('The single-PSU alert was cleared; both modules are redundant', 'HCI')).toEqual([]);
  });

  it.each(contrasts)('scopes speed comparisons in %s', (symptom, expected) => {
    expect(caseIds(String(symptom), 'HCI')).toEqual(expected);
  });

  it.each([
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, according to the switch, on another port',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, on another port',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, on host 10.0.0.2 port 2',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, 1.5% drops on another port',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, node 1.2 eth0',
    'Port negotiated at 1 Gbps, however, rated 10 Gbps, NIC 2',
    'NIC not currently capable of 10 Gbps but negotiated at 1 Gbps',
    'NIC never actually negotiated at 1 Gbps but rated 10 Gbps',
    'NIC no longer rated 10 Gbps but negotiated at 1 Gbps',
    'NIC isn’t capable of 10 Gbps but negotiated at 1 Gbps',
    'NIC wasn’t negotiated at 1 Gbps but rated 10 Gbps',
    'NICs aren\'t capable of 10 Gbps but negotiated at 1 Gbps',
    'NICs aren’t capable of 10 Gbps but negotiated at 1 Gbps',
    'NICs weren\'t rated 10 Gbps but negotiated at 1 Gbps',
    'NIC hasn\'t negotiated at 1 Gbps but rated 10 Gbps',
    'NICs haven\'t negotiated at 1 Gbps but expected 10 Gbps',
    'NIC capable of 1 Gbps but negotiated at 10 Gbps, unexpected',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, hasn’t downshifted',
    'NICs haven\'t downshifted',
    'NICs haven’t downshifted',
    'NIC wasn\'t downshifted',
    'NICs weren\'t downshifted',
  ])('rejects cross-interface or denied speeds in %s', symptom => {
    expect(caseIds(symptom, 'HCI')).toEqual([]);
  });

  it.each([
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, not expected',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, unexpected',
    'NIC capable of 10 Gbps but negotiated at 1 Gbps, as expected',
    'NIC negotiated speed is lower than rated 10 Gbps but negotiated at 1 Gbps',
    'NIC negotiated lower than usual, not rated for outdoor use',
    'NIC negotiated at 1 Gbps but rated 10 Gbps, packet drops increasing',
  ])('keeps independent rate evidence in %s', symptom => {
    expect(caseIds(symptom, 'HCI')).toEqual(['hci_nic_rate']);
  });

  it('keeps speed-comparison clause splitting linear on long whitespace padding', () => {
    const start = performance.now();
    expect(caseIds(`NIC capable of 10 Gbps${' '.repeat(25_000)}x`, 'HCI')).toEqual([]);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('keeps speed-order comparison linear on repeated negotiated tokens', () => {
    const start = performance.now();
    expect(caseIds(`NIC rated 10 Gbps 1 Gbps ${'negotiated '.repeat(10_000)}x`, 'HCI')).toEqual(['hci_nic_rate']);
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('routes a lower negotiated port and ignores packet loss', () => {

    expect(caseIds('NIC negotiated at 1 Gbps on a 10 Gbps capable port', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('NIC capable of 10 Gbps negotiated at 1 Gbps', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('uplink port negotiated lower than its capability; management stays separate', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('packet loss increased and drop counters are climbing', 'HCI')).toEqual([]);
  });

  it('keeps an unnamed offline datastore off a named transport and still routes fibre channel', () => {
    expect(caseIds('datastore offline and the type was never stated', 'HCI')).toEqual(['hci_storage_offline']);
    expect(caseIds('fibre channel volume is offline while disconnected', 'HCI')).toEqual(['hci_storage_offline']);
    expect(caseIds('that volume was offline last quarter and is online now', 'HCI')).toEqual([]);
  });

  it('routes a storage-scoped speed recommendation without borrowing the latency case', () => {
    expect(caseIds('가상 스토리지 망 권고는 10 gigabit이고 측정 이용률은 미확인이다', 'HCI')).toEqual(['hci_vs_bandwidth']);
    expect(caseIds('recommendation is 10 gigabit on gigabit links', 'HCI')).toEqual([]);
    expect(caseIds('latency', 'HCI')).toEqual([]);
  });

  it('keeps active families and drops a healthy power clause on another product alias', () => {
    expect(caseIds('전원은 정상이다. 파이버 채널 저장소가 오프라인이다.', 'SCP')).toEqual(['hci_storage_offline']);
    expect(caseIds('Only one power module available', 'FortiOS')).toEqual([]);
  });

  it('covers catalog aliases, negations, and mixed families outside the oracle', () => {
    expect(caseIds('PSU redundancy lost; one of two supplies is present', 'Sangfor HCI')).toEqual(['hci_psu_single']);
    expect(caseIds('전원 모듈 두 개 중 하나만 사용 가능', 'HCI_SCP')).toEqual(['hci_psu_single']);
    expect(caseIds('Physical NIC speed degraded from 10 Gbps to 1 Gbps', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('NIC negotiated 1000 Mbps', 'HCI')).toEqual([]);
    expect(caseIds('FC 데이터스토어 연결 끊김: VM 0, 용량 0', 'HCI')).toEqual(['hci_storage_offline']);
    expect(caseIds('Storage network bandwidth recommendation: 10 GbE vs 1 GbE', 'HCI')).toEqual(['hci_vs_bandwidth']);
    expect(caseIds('the uplink is 10GbE', 'HCI')).toEqual([]);
    expect(caseIds('Storage is not offline. Both PSUs healthy.', 'HCI')).toEqual([]);
    expect(caseIds('Storage offline alert cleared; physical NIC speed dropped', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('전원 모듈 이상 없음. 스토리지 지연 없음', 'HCI')).toEqual([]);
    expect(caseIds('Physical interface rate did not drop', 'HCI')).toEqual([]);
    expect(caseIds('Storage offline? Type unknown', 'HCI')).toEqual(['hci_storage_offline']);
    expect(caseIds('지난주 스토리지 오프라인 경보는 해제됨', 'HCI')).toEqual([]);
    expect(caseIds('legacy heartbeat alert cleared', 'HCI')).toEqual([]);
    expect(caseIds('Physical interface packet drop rate high', 'HCI')).toEqual([]);
    expect(caseIds('Power module redundancy is sufficient', 'HCI')).toEqual([]);
    expect(caseIds('Physical NIC speed dropped; FC datastore unavailable', 'HCI')).toEqual(['hci_nic_rate', 'hci_storage_offline']);
    expect(caseIds('Storage Offline', 'IAG')).toEqual([]);
    expect(caseIds('HCI storage offline')).not.toContain('epp_agent_offline');
  });

  it('does not treat a healthy count, a cleared drop, or a negated transport as the active fault', () => {
    expect(caseIds('Both power modules are available, 2 of 2', 'HCI')).toEqual([]);
    expect(caseIds('전원 모듈 둘 다 사용 가능하다', 'HCI')).toEqual([]);
    expect(caseIds('The NIC rate-drop alert was cleared', 'HCI')).toEqual([]);
    expect(caseIds('Link is back online. Physical NIC speed dropped.', 'HCI')).toEqual(['hci_nic_rate']);
    expect(caseIds('rated 1 Gbps and negotiated 1 Gbps on the NIC', 'HCI')).toEqual([]);
    const negated = suggestRca('Fibre channel is not used. The datastore is offline.', 'HCI');
    expect(caseIds(negated.symptom, 'HCI')).toEqual(['hci_storage_offline']);
    expect(JSON.stringify(negated.candidates).toLowerCase()).not.toMatch(/hba|fabric/);
    const notFc = suggestRca('Datastore offline, and the type is not FC', 'HCI');
    expect(notFc.candidates.map(row => row.caseId)).toEqual(['hci_storage_offline']);
    expect(JSON.stringify(notFc.candidates).toLowerCase()).not.toMatch(/hba|fabric/);
    expect(caseIds('스토리지 네트워크 대역이 부족하다는 경고', 'HCI')).toEqual(['hci_vs_bandwidth']);
    expect(caseIds('Virtual storage network is healthy', 'HCI')).toEqual([]);
    expect(caseIds('FC datastore offline')).toEqual(['hci_storage_offline']);
  });

  it('withholds a credential-bearing symptom instead of echoing it', () => {
    const marker = 'synthetic-value';
    for (const prefix of ['password', 'Authorization: Bearer ', 'Cookie: ']) {
      const result = suggestRca(`storage offline ${prefix}=${marker}`, 'HCI');
      expect(result.symptom).toBe('[credential withheld]');
      expect(result.candidates).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(marker);
    }
  });

  it.each(['Interest rate drop', 'Heartbeat status', 'No PSU redundancy lost',
    'PSU shows no redundancy loss', 'NIC packet drop counters rising', 'NIC packet rate dropped',
    'NIC negotiated at 10 Gbps on a 10 Gbps capable port, RX drops increasing',
    'NIC negotiated at 1 Gbps, frame drops increasing',
    'NIC negotiated at 10 Gbps on a 10 Gbps capable port, no downshift',
    'Physical NIC has not downshifted',
    'No datastore is offline', 'Storage is not unavailable', 'No offline volumes',
    'The FC datastore is not currently offline', 'Storage was never unavailable',
    'NIC rated 1 Gbps negotiated 1000 Mbps', 'NIC capable of 10 Gbps negotiated 10 Gbps',
    'Virtual storage network bandwidth recommendation cleared'])('does not infer an incident from %s', symptom => {
    expect(caseIds(symptom, 'HCI')).toEqual([]);
  });
});
