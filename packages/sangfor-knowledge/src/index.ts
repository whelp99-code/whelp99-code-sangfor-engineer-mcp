import { KnowledgeChunk, ProductCode, normalizeProduct } from '@sangfor/shared';

const MANUAL_CHUNKS: KnowledgeChunk[] = [
  {
    id: 'manual_hci_precheck_001',
    sourceType: 'manual',
    product: 'HCI',
    title: 'HCI Deployment Precheck',
    section: 'Network and Storage Readiness',
    text: 'Before HCI cluster initialization, verify management network reachability, storage network isolation, interface mapping, MTU consistency, DNS/NTP, license status, and node hardware health.',
    trustLevel: 'official'
  },
  {
    id: 'manual_hci_migration_001',
    sourceType: 'manual',
    product: 'HCI',
    title: 'HCI VM Migration Planning',
    section: 'Source Platform and Rollback',
    text: 'For VM migration or DR PoC, confirm source hypervisor, VM count, storage size, RPO/RTO expectation, backup state, network mapping, and rollback window before production cutover.',
    trustLevel: 'official'
  },
  {
    id: 'manual_iag_policy_001',
    sourceType: 'manual',
    product: 'IAG',
    title: 'IAG Policy Design',
    section: 'Users, Groups and Internet Access Control',
    text: 'For IAG access policy design, collect user group source, authentication integration, URL category policy, application control policy, logging requirement, bypass exception, and rollback policy.',
    trustLevel: 'official'
  },
  {
    id: 'manual_endpoint_secure_001',
    sourceType: 'manual',
    product: 'ENDPOINT_SECURE',
    title: 'Endpoint Secure Deployment',
    section: 'Agent Rollout and Policy Validation',
    text: 'For Endpoint Secure rollout, verify endpoint OS support, agent installation method, network reachability to management server, AV/EDR policy baseline, exception list, and staged deployment group.',
    trustLevel: 'official'
  },
  {
    id: 'manual_cyber_command_001',
    sourceType: 'manual',
    product: 'CYBER_COMMAND',
    title: 'Cyber Command Integration',
    section: 'Event Collection and Dashboard Verification',
    text: 'For Cyber Command, verify event source list, collector reachability, time synchronization, alert rule mapping, dashboard scope, report recipients, and incident response workflow.',
    trustLevel: 'official'
  },
  {
    id: 'manual_hci_storage_001',
    sourceType: 'manual',
    product: 'HCI',
    version: '6.11',
    title: 'HCI Storage Network Design',
    section: 'MTU and Bonding',
    text: 'Storage network should use dedicated VLAN, LACP bonding where supported, jumbo frame MTU 9000 only when end-to-end path supports it. Validate switch port MTU before cluster init.',
    trustLevel: 'official'
  },
  {
    id: 'manual_hci_dr_001',
    sourceType: 'manual',
    product: 'HCI',
    title: 'HCI DR PoC Checklist',
    section: 'Replication and Failover',
    text: 'DR PoC requires defined RPO/RTO, replication bandwidth test, failover rehearsal window, DNS/VIP plan, and documented rollback to primary site.',
    trustLevel: 'official'
  },
  {
    id: 'manual_iag_auth_001',
    sourceType: 'manual',
    product: 'IAG',
    title: 'IAG Authentication Integration',
    section: 'LDAP/AD and MFA',
    text: 'Collect identity source type, bind account permissions, MFA method, session timeout, and break-glass admin account policy before enabling production policies.',
    trustLevel: 'official'
  },
  {
    id: 'manual_iag_audit_001',
    sourceType: 'manual',
    product: 'IAG',
    title: 'IAG Audit and Compliance',
    section: 'Logging Retention',
    text: 'Enable URL access logs, policy hit logs, and export to SIEM. Define retention period and PII redaction rules per customer compliance requirement.',
    trustLevel: 'official'
  },
  {
    id: 'manual_endpoint_secure_edr_001',
    sourceType: 'manual',
    product: 'ENDPOINT_SECURE',
    title: 'Endpoint Secure EDR Tuning',
    section: 'Detection and Exceptions',
    text: 'Baseline EDR detections in monitor mode for two weeks before enforcement. Document application allow-list exceptions with owner approval and expiry date.',
    trustLevel: 'official'
  },
  {
    id: 'manual_endpoint_secure_update_001',
    sourceType: 'manual',
    product: 'ENDPOINT_SECURE',
    title: 'Endpoint Secure Update Policy',
    section: 'Staged Signature Rollout',
    text: 'Stage AV/EDR signature updates by pilot group. Verify offline update repository for air-gapped segments before wide rollout.',
    trustLevel: 'official'
  },
  {
    id: 'manual_cyber_command_alert_001',
    sourceType: 'manual',
    product: 'CYBER_COMMAND',
    title: 'Cyber Command Alert Tuning',
    section: 'Noise Reduction',
    text: 'Start with default use-case packs, tune false positives per asset criticality, map alerts to severity matrix and on-call escalation path.',
    trustLevel: 'official'
  },
  {
    id: 'manual_cyber_command_siem_001',
    sourceType: 'manual',
    product: 'CYBER_COMMAND',
    title: 'Cyber Command SIEM Export',
    section: 'Syslog and API',
    text: 'Validate syslog format (CEF/JSON), throughput capacity, and API rate limits for bidirectional ticket integration with ITSM.',
    trustLevel: 'official'
  },
  // ── HCI failure-response lessons (verified read-only on a 6.11.1_R1 3-node lab, 2026-12) ──
  // The management plane (alerts, VM, HA, cluster) is vendor-encrypted (Filter::decrypt), so these
  // cover what the web console misses: node hardware and storage internals read over SSH. Standard
  // IPMI/SMART/ethtool/gluster commands only; no device mutation, no decrypted vendor source.
  {
    id: 'lesson_hci_scope_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Alert/Cluster Source of Truth vs SSH Hardware Checks',
    section: 'Failure Response Scope',
    text: 'HCI alert, license and cluster status are read from the web console API (/vapi/extjs/...), which is the source of truth because the decision logic (VTP Perl modules) is vendor-encrypted and unreadable. The console does NOT surface per-node hardware detail (which PSU failed, memory ECC, disk SMART, real link speed, gluster heal). For those, log in to each node over SSH (root) and run the IPMI/SMART/ethtool/gluster checks below. Read-only.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_power_supply_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Power Supply AC Lost / Single Power Module',
    section: 'Hardware Diagnostics',
    text: 'Console alert "only one power module available" does not name the failed PSU. On each node run: ipmitool sdr type "Power Supply"; column 5 showing "AC lost" is abnormal, "Presence" without "AC lost" is normal. ipmitool chassis status shows Main Power Fault and Power Restore Policy. The product\'s own plaintext sf/bin/check_power_supply.pl uses the same command and the same AC-lost / 0-Watts logic. Action (human, on site): confirm both PSUs are cabled to separate power feeds.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_memory_ecc_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Correctable Memory ECC',
    section: 'Hardware Diagnostics',
    text: 'Check: ipmitool sel elist | grep -i "Correctable ECC" shows the DIMM slot and time. A single correctable ECC is not urgent, but repeats on the same DIMM slot mean replacement. Caveat: the BMC clock resets to a past date on every AC loss and is often years behind, so convert event times only within the same power cycle. Action (human): replace the DIMM if one slot repeats.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_disk_smart_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI NVMe/SSD SMART Failure',
    section: 'Hardware Diagnostics',
    text: 'Check: smartctl -H -A /dev/nvmeXnY (watch overall-health FAILED, Critical Warning != 0x00, Percentage Used >= 100%, rising Media and Data Integrity Errors) and nvme error-log /dev/nvmeXnY. A failed disk not currently in the virtual storage (zero writes, no mount, no holder) is no immediate data risk but must be replaced. Action (human): if in use, migrate data first; never re-add a FAILED disk to storage.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_nic_speed_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Port Speed Degradation',
    section: 'Network Diagnostics',
    text: 'Console alert "physical interface rate drop" means a 10G-capable port negotiated 1G/100M. Authoritative check is ethtool <iface> | grep Speed. Do NOT trust /sys/class/net/eth0/speed: eth0 is in bridge/promisc mode and reads a false 10 there; eth1 (storage network) sysfs speed is correct. Also check rx_crc_errors and carrier_changes. Action (human): replace cable, then verify switch port speed.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_gluster_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Virtual Storage (gluster) Status',
    section: 'Storage Diagnostics',
    text: 'A HCI virtual datastore maps to a gluster replicated volume. The gluster binary lives inside the glusterd container at /sf/vs/glusterfs/sbin/gluster; run it with nerdctl -n k8s.io exec <glusterd-container> <gluster> volume status --xml (brick status 1 is running; the plain table wraps long paths) and peer status (Connected). Do not use volume heal <vol> info as a routine check: on the lab it answered for only 5 of 17 bricks ("Invalid argument" or no count on data bricks) and it attaches a client to the storage shared memory, so zero entries there does not prove the replicas are in sync. Native Self-heal Daemon showing N can be normal because Sangfor drives repair itself. Do not run manual gluster repair; ask Sangfor for the repair backlog when replica health is in doubt.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_fc_misconfig_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI FC-Registered Storage Without FC Hardware',
    section: 'Storage Diagnostics',
    text: 'A storage registered as FC (lvtype fc in /cfs/storage.cfg) can be offline because the node has no FC HBA at all. Check: ls /sys/class/fc_host/* (empty means no FC). In that case "check the FC path" is wrong advice; the registration is stale and the storage is a de-registration candidate (human decision). Confirm it is unused before de-registering.',
    trustLevel: 'internal'
  },
  {
    id: 'lesson_hci_reboot_core_001',
    sourceType: 'lesson',
    product: 'HCI',
    version: '6.11.1_R1',
    title: 'HCI Unexpected Reboot and Management Core Dumps',
    section: 'Cluster Diagnostics',
    text: 'Cluster/HA/reboot decision code is vendor-encrypted, so diagnose from live state and logs. Reboot history: who -b, uptime, ipmitool sel elist. Prior-day logs are compressed at /sf/log/<day>.tar.zst (read with zstd -dc <file> | tar -xO <path>). Management-process crashes: ls -lt /sf/data/local/dump (core-vtpdaemon/core-vtpcron). A reboot with no shutdown record and no BMC clock reset is likely a software hang, not a power cut. Recurring crashes or an unexplained reboot: escalate to Sangfor; do not restart services (start order is encrypted).',
    trustLevel: 'internal'
  }
];

export function searchManuals(input: { product?: string; version?: string; query?: string; limit?: number }): KnowledgeChunk[] {
  const product = normalizeProduct(input.product);
  const query = (input.query ?? '').toLowerCase();
  const scored = MANUAL_CHUNKS
    .filter(chunk => chunk.product === product)
    .map(chunk => {
      const text = `${chunk.title} ${chunk.section ?? ''} ${chunk.text}`.toLowerCase();
      const score = query.split(/\s+/).filter(Boolean).reduce((sum, term) => sum + (text.includes(term) ? 1 : 0), 0);
      return { chunk, score };
    })
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, input.limit ?? 5).map(item => item.chunk);
}

export function getManualSection(id: string): KnowledgeChunk | undefined {
  return MANUAL_CHUNKS.find(chunk => chunk.id === id);
}

export function listSeedManuals(): KnowledgeChunk[] {
  return [...MANUAL_CHUNKS];
}
