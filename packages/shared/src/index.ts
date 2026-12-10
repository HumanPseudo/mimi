import { z } from "zod";

export const ToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
});

export type Tool = z.infer<typeof ToolSchema>;

export const RoleConfigSchema = z.object({
  id: z.string(),
  name: z.string(),
  tokenBudget: z.number().optional(),
  systemPrompt: z.string().optional(),
  memoryScope: z.string().optional(),
});

export type RoleConfig = z.infer<typeof RoleConfigSchema>;

export const SessionSchema = z.object({
  id: z.string(),
  roleId: z.string(),
  startedAt: z.date(),
  endedAt: z.date().optional(),
  tokensUsed: z.number().optional(),
  memoryRetrieved: z.boolean().optional(),
});

export type Session = z.infer<typeof SessionSchema>;
