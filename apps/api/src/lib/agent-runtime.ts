import { and, asc, eq } from "drizzle-orm";
import { db } from "../db";
import {
  agentModelPolicies,
  agentTools,
  agents,
  aiModels,
  providerAccounts,
  providers,
  roleTools,
  roles,
  tools,
} from "../db/schema";

export type ResolvedTool = {
  id: string;
  name: string;
  enabled: boolean;
  approvalMode: string;
  source: "agent" | "role";
};

export type ResolvedPolicy = {
  id: string;
  taskScope: string;
  priority: number;
  mode: string;
  providerAccountId: string;
  providerAccountName: string;
  providerAccountAuthRef: string | null;
  providerId: string;
  providerName: string;
  providerKind: string;
  providerBaseUrl: string | null;
  modelId: string;
  modelKey: string;
  modelDisplayName: string;
  contextWindow: number | null;
  supportsTools: boolean;
  inputCostPer1mMicro: number | null;
  outputCostPer1mMicro: number | null;
};

export type ResolvedAgent = {
  agent: typeof agents.$inferSelect;
  role: typeof roles.$inferSelect;
  effective: {
    systemPrompt: string | null;
    memoryScope: string | null;
    tokenBudget: number | null;
  };
  tools: ResolvedTool[];
  toolSource: "agent" | "role";
  routing: ResolvedPolicy[];
};

export async function resolveAgent(agentId: string): Promise<ResolvedAgent | null> {
  const agent = await db.query.agents.findFirst({ where: eq(agents.id, agentId) });
  if (!agent) return null;
  const role = await db.query.roles.findFirst({ where: eq(roles.id, agent.roleId) });
  if (!role) return null;

  const [roleToolRows, agentToolRows, policyRows] = await Promise.all([
    db
      .select({ id: tools.id, name: tools.name })
      .from(roleTools)
      .innerJoin(tools, eq(roleTools.toolId, tools.id))
      .where(eq(roleTools.roleId, role.id)),
    db
      .select({
        id: tools.id,
        name: tools.name,
        enabled: agentTools.enabled,
        approvalMode: agentTools.approvalMode,
      })
      .from(agentTools)
      .innerJoin(tools, eq(agentTools.toolId, tools.id))
      .where(eq(agentTools.agentId, agent.id)),
    db
      .select({
        id: agentModelPolicies.id,
        taskScope: agentModelPolicies.taskScope,
        priority: agentModelPolicies.priority,
        mode: agentModelPolicies.mode,
        providerAccountId: providerAccounts.id,
        providerAccountName: providerAccounts.name,
        providerAccountAuthRef: providerAccounts.authRef,
        providerId: providers.id,
        providerName: providers.name,
        providerKind: providers.kind,
        providerBaseUrl: providers.baseUrl,
        modelId: aiModels.id,
        modelKey: aiModels.modelKey,
        modelDisplayName: aiModels.displayName,
        contextWindow: aiModels.contextWindow,
        supportsTools: aiModels.supportsTools,
        inputCostPer1mMicro: aiModels.inputCostPer1mMicro,
        outputCostPer1mMicro: aiModels.outputCostPer1mMicro,
      })
      .from(agentModelPolicies)
      .innerJoin(providerAccounts, eq(agentModelPolicies.providerAccountId, providerAccounts.id))
      .innerJoin(providers, eq(providerAccounts.providerId, providers.id))
      .innerJoin(aiModels, eq(agentModelPolicies.modelId, aiModels.id))
      .where(
        and(
          eq(agentModelPolicies.agentId, agent.id),
          eq(agentModelPolicies.enabled, true),
          eq(providerAccounts.status, "active"),
          eq(aiModels.isActive, true),
        ),
      )
      .orderBy(asc(agentModelPolicies.taskScope), asc(agentModelPolicies.priority), asc(agentModelPolicies.mode)),
  ]);

  const inherited: ResolvedTool[] = roleToolRows.map((r) => ({
    id: r.id,
    name: r.name,
    enabled: true,
    approvalMode: "never",
    source: "role",
  }));
  const overrides: ResolvedTool[] = agentToolRows.map((r) => ({
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    approvalMode: r.approvalMode,
    source: "agent",
  }));

  return {
    agent,
    role,
    effective: {
      systemPrompt: agent.systemPrompt ?? role.systemPrompt ?? null,
      memoryScope: agent.memoryScope ?? role.memoryScope ?? null,
      tokenBudget: agent.tokenBudget ?? role.tokenBudget ?? null,
    },
    tools: (overrides.length > 0 ? overrides : inherited).sort((a, b) => a.name.localeCompare(b.name)),
    toolSource: overrides.length > 0 ? "agent" : "role",
    routing: policyRows,
  };
}

export function pickModelPolicy(routing: ResolvedPolicy[], taskScope?: string): { policy: ResolvedPolicy | null; reason: string } {
  const scope = (taskScope ?? "default").trim() || "default";
  const enabled = routing; // already filtered
  const exact = enabled.filter((p) => p.taskScope === scope).sort((a, b) => a.priority - b.priority);
  if (exact.length > 0) return { policy: exact[0], reason: `matched taskScope=${scope} priority=${exact[0].priority}` };
  if (scope !== "default") {
    const fallback = enabled.filter((p) => p.taskScope === "default").sort((a, b) => a.priority - b.priority);
    if (fallback.length > 0) return { policy: fallback[0], reason: `fallback to taskScope=default for requested=${scope}` };
  }
  if (enabled.length > 0) return { policy: enabled[0], reason: `fallback to first enabled policy (scope=${enabled[0].taskScope})` };
  return { policy: null, reason: "no model policy configured" };
}

export function toPublicPolicy(policy: ResolvedPolicy) {
  const { providerAccountAuthRef: _authRef, ...safe } = policy;
  return safe;
}
