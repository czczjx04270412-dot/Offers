import {
  InterviewContextSchema,
  SAMPLE_INTERVIEW_CONTEXT,
  LANGUAGES,
} from "@deepinterview/shared";
import { serverEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const response = await fetch(`${serverEnv.agentApiUrl}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const body: unknown = await response.json();
    if (
      !response.ok ||
      !body ||
      typeof body !== "object" ||
      !("ok" in body) ||
      body.ok !== true
    ) {
      throw new Error("Agent unavailable");
    }
  } catch {
    return Response.json(
      { ok: false, services: { web: true, agent: false } },
      { status: 503 },
    );
  }
  const parsed = InterviewContextSchema.parse(SAMPLE_INTERVIEW_CONTEXT);
  return Response.json({
    ok: true,
    wp: "WP-0",
    session_id: parsed.session_id,
    questions: parsed.plan.questions.length,
    languages_supported: LANGUAGES.length,
    services: { web: true, agent: true },
  });
}
