import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

export async function createHarnessSession(roleConfig: { allowedTools: string[] }) {
  const { session } = await createAgentSession({
    sessionManager: SessionManager.inMemory(),
    tools: roleConfig.allowedTools,
  });
  return session;
}