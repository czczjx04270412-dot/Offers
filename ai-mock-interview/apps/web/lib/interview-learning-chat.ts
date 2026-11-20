import { z } from "zod";

const LearningImportResponse = z.object({
  data: z.object({
    sessionUuid: z.uuid(),
    path: z.string(),
    reused: z.boolean(),
  }),
});

export function getLearningChatPath(payload: unknown): string | null {
  const parsed = LearningImportResponse.safeParse(payload);
  if (!parsed.success) return null;
  const { sessionUuid, path } = parsed.data.data;
  return path === `/agent-learning/chat/${sessionUuid}` ? path : null;
}

export async function ensureLearningSession(signal: AbortSignal): Promise<void> {
  async function initSession() {
    const response = await fetch("/api/agent/session", {
      credentials: "same-origin",
      signal,
    });
    if (!response.ok) throw new Error("Learning service unavailable");
  }
  // Match the lock in Agent Learning so simultaneous tabs share one cookie.
  if (navigator.locks) {
    await navigator.locks.request("knowvia-learning-session", { signal }, initSession);
  } else {
    await initSession();
  }
}
