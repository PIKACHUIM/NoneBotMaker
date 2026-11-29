import type { PolicyRecord, PolicyType, GroupRecord, JsonObject } from '../../../shared/types';
import { effectivePolicyConfig, resolveGroupIdentity, type GroupPolicyLayers } from '../../../shared/plugin-catalog';
import { memoryContextTokens } from '../../../shared/memory-context';
import type { RecordRepository } from '../../storage/repository';

const POLICY_FIELDS: Array<[PolicyType, 'identityPolicyId' | 'dialogPolicyId' | 'voicePolicyId' | 'memoryPolicyId' | 'costPolicyId']> = [
  ['identity', 'identityPolicyId'],
  ['dialog', 'dialogPolicyId'],
  ['voice', 'voicePolicyId'],
  ['memory', 'memoryPolicyId'],
  ['cost', 'costPolicyId'],
];

/** Policy ids as read from a stored conversation record. */
export type PolicySelection = Record<string, unknown>;

async function loadPolicy(records: RecordRepository, type: PolicyType, id: string): Promise<PolicyRecord | null> {
  if (!id) return null;
  const record = await records.get('policies', id);
  if (!record || record.type !== type || record.enabled === false) return null;
  return record as unknown as PolicyRecord;
}

/** Loads the enabled capability policies referenced by one conversation. */
export async function loadPolicyLayers(records: RecordRepository, group: PolicySelection): Promise<GroupPolicyLayers> {
  const id = (key: string) => typeof group[key] === 'string' ? group[key] as string : '';
  const identity = await loadPolicy(records, 'identity', id('identityPolicyId'));
  // A conversation may pick its own voice policy; otherwise it inherits the identity default.
  const [dialog, voice, memory, cost] = await Promise.all([
    loadPolicy(records, 'dialog', id('dialogPolicyId')),
    loadPolicy(records, 'voice', id('voicePolicyId') || identity?.voicePolicyId || ''),
    loadPolicy(records, 'memory', id('memoryPolicyId')),
    loadPolicy(records, 'cost', id('costPolicyId')),
  ]);
  const layers: GroupPolicyLayers = {};
  if (identity) layers.identity = identity;
  if (dialog) layers.dialog = dialog;
  if (voice) layers.voice = voice;
  if (memory) layers.memory = memory;
  if (cost) layers.cost = cost;
  return layers;
}

export function hasPolicySelection(group: PolicySelection): boolean {
  return POLICY_FIELDS.some(([, key]) => typeof group[key] === 'string' && (group[key] as string) !== '');
}

/** Merges plugin defaults, the selected policies and the per-conversation settings. */
export function resolveGroupConfig(
  group: Pick<GroupRecord, 'config'>,
  layers: GroupPolicyLayers,
  pluginConfig: JsonObject | undefined,
): JsonObject {
  const config = effectivePolicyConfig(pluginConfig, layers, group.config);
  // The voice policy may point at a dedicated speech provider instead of the chat provider.
  if (layers.voice?.providerId) config.voice_provider_id = layers.voice.providerId;
  return config;
}

/** Rewrites a conversation record so the chatbot runtime reads resolved policy values directly. */
export function applyGroupPolicies(group: GroupRecord, layers: GroupPolicyLayers, pluginConfig: JsonObject | undefined): GroupRecord {
  if (!layers.identity?.enabled || !layers.dialog?.enabled) throw new Error('required_policy_unavailable');
  if ((group.inputCostPerMillion ?? 0) > 0 || (group.outputCostPerMillion ?? 0) > 0) throw new Error('legacy_model_price_requires_migration');
  if (!layers.cost && ((group.dailyCostLimit ?? 0) > 0 || (group.monthlyCostLimit ?? 0) > 0 || (group.totalCostLimit ?? 0) > 0))
    throw new Error('legacy_budget_requires_cost_policy');
  const cost = layers.cost?.config;
  return {
    ...group,
    ...resolveGroupIdentity(group, layers.identity),
    toolIds: [...new Set(layers.identity.toolIds ?? [])],
    memoryPolicy: layers.memory?.enabled ? {
      memoryMode: ['manual', 'review', 'auto'].includes(String(layers.memory.config?.memoryMode))
        ? layers.memory.config.memoryMode as 'manual' | 'review' | 'auto' : 'manual',
      maxEntries: typeof layers.memory.config?.maxEntries === 'number' ? layers.memory.config.maxEntries : 100,
      retentionDays: typeof layers.memory.config?.retentionDays === 'number' ? layers.memory.config.retentionDays : 7,
      contextTokens: memoryContextTokens(layers.memory.config?.memoryContextLength),
    } : undefined,
    dailyCostLimit: typeof cost?.dailyCostLimit === 'number' ? cost.dailyCostLimit : 0,
    monthlyCostLimit: typeof cost?.monthlyCostLimit === 'number' ? cost.monthlyCostLimit : 0,
    totalCostLimit: typeof cost?.totalCostLimit === 'number' ? cost.totalCostLimit : 0,
    config: resolveGroupConfig(group, layers, pluginConfig),
  };
}
