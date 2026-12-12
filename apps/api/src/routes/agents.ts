import { Hono } from "hono";
import { asc, eq } from "drizzle-orm";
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

type ToolInfo = {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  approvalMode: "never" | "on_risky" | "always";
  source: "agent" | "role";
};

export const agentsRoute = new Hono();

agentsRoute.get("/tree", async (c) => {
  const [roleRows, agentRows, roleToolRows, agentToolRows, policyRows] = await Promise.all([
    db.select().from(roles).orderBy(asc(roles.name)),
    db.select().from(agents).orderBy(asc(agents.name)),
    db
      .select({
        roleId: roleTools.roleId,
        toolId: tools.id,
        toolName: tools.name,
        toolDescription: tools.description,
      })
      .from(roleTools)
      .innerJoin(tools, eq(roleTools.toolId, tools.id)),
    db
      .select({
        agentId: agentTools.agentId,
        toolId: tools.id,
        toolName: tools.name,
        toolDescription: tools.description,
        enabled: agentTools.enabled,
        approvalMode: agentTools.approvalMode,
      })
      .from(agentTools)
      .innerJoin(tools, eq(agentTools.toolId, tools.id)),
    db
      .select({
        id: agentModelPolicies.id,
        agentId: agentModelPolicies.agentId,
        taskScope: agentModelPolicies.taskScope,
        priority: agentModelPolicies.priority,
        mode: agentModelPolicies.mode,
        enabled: agentModelPolicies.enabled,
        notes: agentModelPolicies.notes,
        accountId: providerAccounts.id,
        accountName: providerAccounts.name,
        accountStatus: providerAccounts.status,
        billingType: providerAccounts.billingType,
        providerId: providers.id,
        providerName: providers.name,
        providerKind: providers.kind,
        modelId: aiModels.id,
        modelKey: aiModels.modelKey,
        modelDisplayName: aiModels.displayName,
        isUncensored: aiModels.isUncensored,
        contextWindow: aiModels.contextWindow,
        supportsTools: aiModels.supportsTools,
        inputCostPer1mMicro: aiModels.inputCostPer1mMicro,
        outputCostPer1mMicro: aiModels.outputCostPer1mMicro,
      })
      .from(agentModelPolicies)
      .innerJoin(providerAccounts, eq(agentModelPolicies.providerAccountId, providerAccounts.id))
      .innerJoin(providers, eq(providerAccounts.providerId, providers.id))
      .innerJoin(aiModels, eq(agentModelPolicies.modelId, aiModels.id))
      .where(eq(agentModelPolicies.enabled, true))
      .orderBy(asc(agentModelPolicies.agentId), asc(agentModelPolicies.taskScope), asc(agentModelPolicies.priority), asc(agentModelPolicies.mode)),
  ]);

  const roleToolsByRole = new Map<string, ToolInfo[]>();
  for (const row of roleToolRows) {
    const list = roleToolsByRole.get(row.roleId) ?? [];
    list.push({
      id: row.toolId,
      name: row.toolName,
      description: row.toolDescription,
      enabled: true,
      approvalMode: "never",
      source: "role",
    });
    roleToolsByRole.set(row.roleId, list);
  }

  const agentToolsByAgent = new Map<string, ToolInfo[]>();
  for (const row of agentToolRows) {
    const list = agentToolsByAgent.get(row.agentId) ?? [];
    list.push({
      id: row.toolId,
      name: row.toolName,
      description: row.toolDescription,
      enabled: row.enabled,
      approvalMode: (row.approvalMode as ToolInfo["approvalMode"]) ?? "never",
      source: "agent",
    });
    agentToolsByAgent.set(row.agentId, list);
  }

  const policiesByAgent = new Map<string, Array<Record<string, unknown>>>();
  for (const row of policyRows) {
    const list = policiesByAgent.get(row.agentId) ?? [];
    list.push({
      id: row.id,
      taskScope: row.taskScope,
      priority: row.priority,
      mode: row.mode,
      enabled: row.enabled,
      notes: row.notes,
      account: {
        id: row.accountId,
        name: row.accountName,
        status: row.accountStatus,
        billingType: row.billingType,
      },
      provider: {
        id: row.providerId,
        name: row.providerName,
        kind: row.providerKind,
      },
      model: {
        id: row.modelId,
        key: row.modelKey,
        displayName: row.modelDisplayName,
        isUncensored: row.isUncensored,
        contextWindow: row.contextWindow,
        supportsTools: row.supportsTools,
        inputCostPer1mMicro: row.inputCostPer1mMicro,
        outputCostPer1mMicro: row.outputCostPer1mMicro,
      },
    });
    policiesByAgent.set(row.agentId, list);
  }

  const agentsByRole = new Map<string, Array<Record<string, unknown>>>();
  for (const agent of agentRows) {
    const inheritedTools = (roleToolsByRole.get(agent.roleId) ?? []).map((t) => ({ ...t }));
    const overrideTools = agentToolsByAgent.get(agent.id);
    const effectiveTools = (overrideTools && overrideTools.length > 0 ? overrideTools : inheritedTools)
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));

    const list = agentsByRole.get(agent.roleId) ?? [];
    list.push({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      roleId: agent.roleId,
      maxSteps: agent.maxSteps,
      description: null,
      effective: {
        systemPrompt: agent.systemPrompt ?? roleRows.find((r) => r.id === agent.roleId)?.systemPrompt ?? null,
        memoryScope: agent.memoryScope ?? roleRows.find((r) => r.id === agent.roleId)?.memoryScope ?? null,
        tokenBudget: agent.tokenBudget ?? roleRows.find((r) => r.id === agent.roleId)?.tokenBudget ?? null,
      },
      overrides: {
        systemPrompt: agent.systemPrompt,
        memoryScope: agent.memoryScope,
        tokenBudget: agent.tokenBudget,
      },
      modelRouting: policiesByAgent.get(agent.id) ?? [],
      tools: effectiveTools,
      toolSource: overrideTools && overrideTools.length > 0 ? "agent" : "role",
    });
    agentsByRole.set(agent.roleId, list);
  }

  const tree = roleRows.map((role) => ({
    role: {
      id: role.id,
      name: role.name,
      description: role.description,
      systemPrompt: role.systemPrompt,
      memoryScope: role.memoryScope,
      tokenBudget: role.tokenBudget,
      color: role.color,
    },
    agents: (agentsByRole.get(role.id) ?? []),
  }));

  return c.json({ ok: true, count: { roles: tree.length, agents: agentRows.length }, tree });
});
