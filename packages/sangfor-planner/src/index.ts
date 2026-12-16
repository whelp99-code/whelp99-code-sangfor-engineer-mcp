import { assessPlanGrounding } from './grounding-assessment.js';
import { reviewFieldCase } from './field-review.js';
export { assessPlanGrounding, assessEngineerGuideGrounding } from './grounding-assessment.js';
export type { EngineerGuideGrounding } from './grounding-assessment.js';
export {
  assembleEngineerCase,
  validateEngineerCase,
  type EngineerCaseAssembly,
  type EngineerCaseIssue,
} from './engineer-case.js';
export {
  applyRequirementRevision,
  attachRequirementsToCase,
  type RequirementRevisionStale,
} from './engineer-requirement-revision.js';
export {
  assessEngineerCase,
  type EngineerAssessmentBinding,
  type EngineerAssessmentRequest,
  type EngineerAssessmentResult,
  type EngineerCaseCoverage,
  type EngineerProductMaturity,
} from './engineer-assessment.js';
export {
  buildEngineerGuide,
  computeEngineerGuideDigest,
  type EngineerGuideBuildRequest,
  type EngineerGuideBuildResult,
  type EngineerGuideStepView,
} from './engineer-guide.js';
import { searchManuals } from '@sangfor/knowledge';
import { searchWiki } from '@sangfor/wiki';
import { loadRagIndex, ragSearch, ragSearchSync } from '@sangfor/rag';
import { classifyTextRisk } from '@sangfor/approval';
import {
  ConfigPlan,
  ConfigStep,
  KnowledgeChunk,
  ProductCode,
  ProjectAnalysis,
  ProjectInput,
  ProjectType,
  normalizeProduct,
  nowId,
  resolveRepoData
} from '@sangfor/shared';

const PROJECT_TYPES: readonly ProjectType[] = [
  'deployment', 'poc', 'migration', 'dr', 'troubleshooting', 'policy_design', 'monitoring',
];

function inferProjectType(input: ProjectInput): ProjectType {
  const explicitProjectType = input.projectType?.trim().toLowerCase();
  const known = PROJECT_TYPES.find(type => type === explicitProjectType);
  if (known) return known;

  const text = `${input.projectType ?? ''} ${(input.requirements ?? []).join(' ')}`;
  if (/\bdr\b|\bdisaster recovery\b|\bfailover\b|재해\s*복구/i.test(text)) return 'dr';
  if (/\bmigration\b|\bp2v\b|\bvmware\b|마이그레이션|이관/i.test(text)) return 'migration';
  if (/\bpoc\b/i.test(text)) return 'poc';
  if (/\btroubleshooting\b|장애/i.test(text)) return 'troubleshooting';
  if (/\bpolicy\b|정책\s*설계/i.test(text)) return 'policy_design';
  if (/\bmonitoring\b|\bevent\b|모니터링/i.test(text)) return 'monitoring';
  return 'deployment';
}

export function analyzeProject(input: ProjectInput): ProjectAnalysis & {
  readonly engineerCase?: ReturnType<typeof reviewFieldCase>;
} {
  const product = normalizeProduct(input.product);
  const projectType = inferProjectType(input);
  const environment = input.environment ?? {};
  const missingInputs: string[] = [];

  if (product === 'HCI' || product === 'HCI_SCP') {
    for (const key of ['nodeCount', 'managementNetwork', 'storageNetwork', 'licenseStatus']) {
      if (!(key in environment)) missingInputs.push(key);
    }
  }
  if (product === 'IAG') {
    for (const key of ['userSource', 'authMethod', 'policyScope', 'loggingRequirement']) {
      if (!(key in environment)) missingInputs.push(key);
    }
  }
  if (product === 'ENDPOINT_SECURE') {
    for (const key of ['endpointCount', 'osMix', 'deploymentMethod', 'pilotGroup']) {
      if (!(key in environment)) missingInputs.push(key);
    }
  }
  if (product === 'CYBER_COMMAND' || product === 'NDR') {
    for (const key of ['eventSources', 'collectorNetwork', 'ntpStatus', 'reportRecipients']) {
      if (!(key in environment)) missingInputs.push(key);
    }
  }

  const riskText = `${product} ${projectType} ${(input.requirements ?? []).join(' ')}`;
  const riskLevel = classifyTextRisk(riskText);

  return {
    ...(Object.hasOwn(environment, 'engineerCase')
      ? { engineerCase: reviewFieldCase(input.product, environment.engineerCase) } : {}),
    customerName: input.customerName,
    detectedProduct: product,
    detectedVersion: input.version,
    projectType,
    riskLevel,
    missingInputs,
    assumptions: [
      'Knowledge references prefer ingested RAG index when available; mock manual/wiki used as fallback.',
      'Console operation is dry-run only until lab validation is completed.',
      'Credentials, OTP, MFA, license keys and customer secrets must be entered by humans and not stored.'
    ],
    recommendedKnowledgeQueries: buildKnowledgeQueries(product, projectType)
  };
}

function buildKnowledgeQueries(product: ProductCode, projectType: ProjectType): string[] {
  const base: Record<ProductCode, string[]> = {
    HCI_SCP: ['SCP OpenAPI resource inventory', 'HA DRS validation', 'VM resource planning', 'license mismatch validation'],
    HCI: ['cluster initialization precheck', 'storage network MTU', 'VM migration rollback', 'DR failover validation'],
    NGFW: ['firewall policy design', 'bandwidth channel configuration', 'VPN validation', 'policy rollback'],
    SCC: ['tenant quota operations', 'cloud resource planning', 'tenant validation', 'support escalation'],
    IAG: ['access policy design', 'authentication integration', 'internet access control logging', 'policy rollback'],
    ENDPOINT_SECURE: ['agent deployment pilot group', 'EDR policy baseline', 'exception policy', 'rollback uninstall package'],
    NDR: ['event source onboarding', 'SOAR playbook validation', 'alert incident validation', 'third party API integration'],
    CYBER_COMMAND: ['event source onboarding', 'NTP validation', 'alert rule mapping', 'dashboard report validation'],
    HIWARE: ['privileged access policy review', 'Google OTP readiness', 'session audit validation', 'approval workflow validation'],
    OTHER: ['official product documentation', 'version compatibility', 'deployment prerequisites', 'support escalation']
  };
  return base[product].map(query => `${query} ${projectType}`);
}

function step(product: ProductCode, phase: ConfigStep['phase'], title: string, description: string, approvalRequired = false, references: KnowledgeChunk[] = []): ConfigStep {
  return {
    id: nowId('step'),
    product,
    phase,
    title,
    description,
    approvalRequired,
    riskLevel: approvalRequired ? 'high' : classifyTextRisk(`${title} ${description}`),
    references: references.map(ref => ref.id)
  };
}

const DEFAULT_RAG_INDEX = resolveRepoData('data/rag/index.json', 'SANGFOR_RAG_INDEX_PATH');

function ragHitsToChunks(hits: KnowledgeChunk[]): KnowledgeChunk[] {
  return hits;
}

async function collectPlanReferences(
  product: ProductCode,
  version: string | undefined,
  query: string
): Promise<{ manualReferences: KnowledgeChunk[]; wikiReferences: KnowledgeChunk[] }> {
  const index = loadRagIndex(DEFAULT_RAG_INDEX);
  const ragQuery = query.trim();
  if (index.chunks.length > 0 && ragQuery) {
    const hits = await ragSearch({ product, version, query: ragQuery, limit: 8, indexPath: DEFAULT_RAG_INDEX });
    if (hits.length) {
      const manualReferences = ragHitsToChunks(hits.map(h => ({
        id: h.id,
        sourceType: h.sourceType,
        product: h.product,
        version: h.version,
        title: h.title,
        section: h.section,
        text: h.text,
        trustLevel: h.trustLevel
      })));
      return { manualReferences, wikiReferences: [] };
    }
    // An indexed refusal must not be replaced with unrelated seed references.
    return { manualReferences: [], wikiReferences: [] };
  }
  return {
    manualReferences: searchManuals({ product, version, query: ragQuery, limit: 5 }),
    wikiReferences: searchWiki({ product, version, query: ragQuery, limit: 5 })
  };
}

/** Sync plan generation — uses hash RAG when index exists, else mock knowledge. */
export function generateConfigPlan(input: ProjectInput): ConfigPlan {
  const analysis = analyzeProject(input);
  const ragQuery = analysis.recommendedKnowledgeQueries.join(' ');
  const index = loadRagIndex(DEFAULT_RAG_INDEX);
  let manualReferences: KnowledgeChunk[];
  let wikiReferences: KnowledgeChunk[];
  if (index.chunks.length > 0 && ragQuery.trim()) {
    const hits = ragSearchSync({ product: analysis.detectedProduct, version: input.version, query: ragQuery, limit: 8, indexPath: DEFAULT_RAG_INDEX });
    manualReferences = hits.map(h => ({
      id: h.id,
      sourceType: h.sourceType,
      product: h.product,
      version: h.version,
      title: h.title,
      section: h.section,
      text: h.text,
      trustLevel: h.trustLevel
    }));
    wikiReferences = [];
  } else {
    manualReferences = searchManuals({ product: analysis.detectedProduct, version: input.version, query: ragQuery, limit: 5 });
    wikiReferences = searchWiki({ product: analysis.detectedProduct, version: input.version, query: ragQuery, limit: 5 });
  }
  const references = [...manualReferences, ...wikiReferences];

  const precheck: ConfigStep[] = [];
  const steps: ConfigStep[] = [];
  const validationPlan: ConfigStep[] = [];
  const rollbackPlan: ConfigStep[] = [];

  if (analysis.detectedProduct === 'HCI' || analysis.detectedProduct === 'HCI_SCP') {
    const product = analysis.detectedProduct;
    precheck.push(
      step(product, 'precheck', 'Confirm node and license readiness', 'Verify node count, serial/license status, management IPs, DNS/NTP, and hardware health.', false, references),
      step(product, 'precheck', 'Validate management and storage networks', 'Verify management reachability, storage network isolation, NIC mapping, link speed, VLAN and MTU consistency.', false, references),
      step(product, 'precheck', 'Confirm source VM migration readiness', 'For VMware/Hyper-V/Nutanix source environments, confirm VM inventory, backup state, network mapping, and rollback window.', false, references)
    );
    steps.push(
      step(product, 'configure', 'Prepare cluster configuration draft', 'Prepare cluster name, node IP mapping, storage pool design, and VM network mapping in dry-run mode.', false, references),
      step(product, 'configure', 'Apply cluster/network configuration', 'Apply HCI/SCP cluster and network settings only after human approval.', true, references),
      step(product, 'configure', 'Start migration or DR workflow', 'Start VM migration, replication, failover rehearsal, or production cutover only after explicit approval.', true, references)
    );
    validationPlan.push(
      step(product, 'validate', 'Validate cluster health', 'Check cluster status, node status, storage pool status, alarms, and NTP synchronization.', false, references),
      step(product, 'validate', 'Validate VM network and migration result', 'Confirm VM connectivity, IP mapping, application check, and rollback readiness.', false, references)
    );
    rollbackPlan.push(
      step(product, 'rollback', 'Return to previous source platform state', 'Keep source VM unchanged until final cutover and restore DNS/routing if validation fails.', true, references)
    );
  }

  if (analysis.detectedProduct === 'IAG') {
    precheck.push(
      step('IAG', 'precheck', 'Collect user, group and authentication source', 'Confirm AD/LDAP/local user source, group mapping, authentication method, and exception accounts.', false, references),
      step('IAG', 'precheck', 'Export current policy and logging settings', 'Capture current IAG policy, routing, and logging state before changes.', false, references)
    );
    steps.push(
      step('IAG', 'configure', 'Draft access policy set', 'Create draft rules for user/group, URL category, application control, time schedule, logging and exception policy.', false, references),
      step('IAG', 'configure', 'Apply access control policy', 'Apply access policy only after approval because it can block users from internet access.', true, references)
    );
    validationPlan.push(step('IAG', 'validate', 'Validate user access and logs', 'Test allowed/blocked traffic, authentication, log visibility, bypass account and rollback policy.', false, references));
    rollbackPlan.push(step('IAG', 'rollback', 'Restore exported policy', 'Rollback to exported policy if critical business access is blocked.', true, references));
  }

  if (analysis.detectedProduct === 'ENDPOINT_SECURE') {
    precheck.push(
      step('ENDPOINT_SECURE', 'precheck', 'Confirm endpoint inventory and pilot group', 'Verify OS versions, endpoint count, pilot users, server reachability and exception requirements.', false, references),
      step('ENDPOINT_SECURE', 'precheck', 'Confirm policy baseline and rollback package', 'Prepare AV/EDR baseline policy, exception policy, uninstall package and staged rollout group.', false, references)
    );
    steps.push(
      step('ENDPOINT_SECURE', 'configure', 'Prepare agent deployment policy', 'Create deployment group and policy draft for pilot rollout.', false, references),
      step('ENDPOINT_SECURE', 'configure', 'Deploy agent to pilot group', 'Deploy agent only after approval because endpoint performance and user work may be affected.', true, references)
    );
    validationPlan.push(step('ENDPOINT_SECURE', 'validate', 'Validate agent and detection status', 'Check agent online status, policy applied status, update status, detection logs and false positive report.', false, references));
    rollbackPlan.push(step('ENDPOINT_SECURE', 'rollback', 'Uninstall or policy rollback', 'Use prepared uninstall or relaxed policy package if business impact is observed.', true, references));
  }

  if (analysis.detectedProduct === 'CYBER_COMMAND' || analysis.detectedProduct === 'NDR') {
    const product = analysis.detectedProduct;
    precheck.push(
      step(product, 'precheck', 'Confirm event sources and time sync', 'Verify event source list, collector network, NTP/timezone consistency, log volume and retention requirement.', false, references),
      step(product, 'precheck', 'Confirm monitoring use case', 'Define alert rules, dashboard scope, report recipients and incident response workflow.', false, references)
    );
    steps.push(
      step(product, 'configure', 'Prepare event collection mapping', 'Draft event source onboarding, parser mapping and dashboard/report plan.', false, references),
      step(product, 'configure', 'Enable alerting/report workflow', 'Enable alerting and reporting only after approval because it may trigger operational notifications.', true, references)
    );
    validationPlan.push(step(product, 'validate', 'Validate event collection and dashboard', 'Confirm event ingestion, correlation, dashboard widgets, alert firing and report delivery.', false, references));
    rollbackPlan.push(step(product, 'rollback', 'Disable new alert/report rules', 'Disable newly created rules and reports if noise or wrong notifications occur.', true, references));
  }

  return {
    id: nowId('plan'),
    customerName: input.customerName,
    product: analysis.detectedProduct,
    version: input.version,
    planTitle: `${analysis.detectedProduct} ${analysis.projectType} configuration plan for ${input.customerName}`,
    planSummary: `Generated senior-engineer style plan with precheck, approval gates, rollback and validation for ${analysis.detectedProduct}.`,
    riskLevel: analysis.riskLevel,
    precheck,
    steps,
    approvalRequiredSteps: [...precheck, ...steps, ...validationPlan, ...rollbackPlan].filter(s => s.approvalRequired),
    rollbackPlan,
    validationPlan,
    manualReferences,
    wikiReferences,
    lessonReferences: []
  };
}

export function validateConfigPlan(plan: ConfigPlan): { ok: boolean; errors: string[]; grounding: ReturnType<typeof assessPlanGrounding> } {
  const errors: string[] = [];
  if (plan.precheck.length === 0) errors.push('precheck is required');
  if (plan.steps.length === 0) errors.push('steps are required');
  if (plan.rollbackPlan.length === 0) errors.push('rollbackPlan is required');
  if (plan.validationPlan.length === 0) errors.push('validationPlan is required');
  if (plan.manualReferences.length + plan.wikiReferences.length === 0) errors.push('manual or wiki references are required');
  const grounding = assessPlanGrounding(plan);
  errors.push(...grounding.issues);
  return { ok: errors.length === 0, errors, grounding };
}

function attachReferences(plan: ConfigPlan, refs: KnowledgeChunk[]): ConfigPlan {
  const refIds = refs.map(r => r.id);
  const mapSteps = (steps: ConfigStep[]) => steps.map(s => ({ ...s, references: refIds }));
  return {
    ...plan,
    manualReferences: refs,
    wikiReferences: [],
    precheck: mapSteps(plan.precheck),
    steps: mapSteps(plan.steps),
    validationPlan: mapSteps(plan.validationPlan),
    rollbackPlan: mapSteps(plan.rollbackPlan)
  };
}

/** Async plan with semantic RAG + optional MiMo rerank for references. */
export async function generateConfigPlanAsync(input: ProjectInput): Promise<ConfigPlan & { grounding: ReturnType<typeof assessPlanGrounding> }> {
  const analysis = analyzeProject(input);
  const { manualReferences, wikiReferences } = await collectPlanReferences(
    analysis.detectedProduct,
    input.version,
    input.requirements?.filter((requirement) => requirement.trim()).join(' ') || analysis.recommendedKnowledgeQueries.join(' ')
  );
  const base = generateConfigPlan(input);
  const refs = [...manualReferences, ...wikiReferences];
  const plan = attachReferences(base, refs);
  return { ...plan, grounding: assessPlanGrounding(plan) };
}

export { analyzeEngineerProvidedCase, engineerProvidedAnalysisSchema, type EngineerProvidedAnalysis } from './engineer-provided-analysis.js';
