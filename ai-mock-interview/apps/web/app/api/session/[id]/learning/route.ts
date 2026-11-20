import { isSupabaseConfigured, serverEnv } from "@/lib/env";
import { SessionViewSchema } from "@/lib/session";
import { buildLearningHandoff } from "@/lib/learning-handoff";
import { isLocalHistoryRequest, SessionHistorySchema } from "@/lib/session-history";
import { getUser } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const cacheControl = "private, no-store";

function exportError(status: number, error: string) {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": cacheControl } },
  );
}

async function findLocalHistorySession(
  apiUrl: string, id: string, secret: string, options: RequestInit,
) {
  const query = new URLSearchParams({ limit: "100" });
  let offset = 0;
  for (;;) {
    query.set("offset", String(offset));
    const response = await fetch(`${apiUrl}/api/sessions?${query}`, {
      ...options, headers: { "X-History-Secret": secret },
    });
    if (!response.ok) throw new Error("Local interview history unavailable");
    const { items, has_more } = SessionHistorySchema.parse(await response.json());
    const session = items.find((item) => item.session_id === id);
    if (session || !has_more) return session;
    if (!items.length) throw new Error("Local interview history pagination failed");
    offset += items.length;
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const verified = query.get("verified") === "1";
  const revision = query.get("revision");
  const taskId = query.get("task");
  try {
    const apiUrl = serverEnv.agentApiUrl;
    const source = `${apiUrl}/api/session/${encodeURIComponent(id)}`;
    const options: RequestInit = {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    };
    let response: Response;
    let localCreatedAt: string | null = null;
    if (verified) {
      if (!revision?.trim() || revision.length > 160 ||
        (taskId !== null && (!taskId.trim() || taskId.length > 160))) {
        return exportError(400, "请提供有效的复盘版本和学习任务参数");
      }
      const owner = new URLSearchParams();
      if (isSupabaseConfigured()) {
        const user = await getUser();
        if (!user?.id) return exportError(401, "请先登录模拟面试");
        owner.set("user_id", user.id);
      } else if (!serverEnv.localInterviewHistory || !isLocalHistoryRequest(request)) {
        return exportError(403, "当前环境未开放面试学习接入");
      }
      const secret = serverEnv.interviewHistorySecret;
      if (!secret) return exportError(503, "暂时无法读取面试记录");
      options.redirect = "error";
      response = await fetch(`${source}/learning-source${owner.size ? `?${owner}` : ""}`, {
        ...options, headers: { "X-History-Secret": secret },
      });
      if (!owner.size && response.status === 404 &&
        (await response.json().catch(() => null))?.detail === "Not Found") {
        const historySession = await findLocalHistorySession(apiUrl, id, secret, options);
        if (!historySession) return exportError(404, "暂时无法读取面试记录");
        localCreatedAt = historySession.created_at;
        response = await fetch(source, options);
      }
    } else {
      response = await fetch(source, options);
    }
    if (!response.ok) {
      if (response.status === 404) return exportError(404, "暂时无法读取面试记录");
      return exportError(503, "暂时无法读取面试记录");
    }
    const parsed = SessionViewSchema.safeParse(await response.json());
    if (!parsed.success || (verified && parsed.data.session_id !== id)) {
      return exportError(502, "面试记录格式不完整");
    }
    if (
      parsed.data.status !== "complete" ||
      !parsed.data.context ||
      !parsed.data.scorecard
    ) {
      return exportError(409, "请等待面试复盘完成后再准备学习任务");
    }
    const handoff = buildLearningHandoff({
      ...parsed.data, created_at: parsed.data.created_at ?? localCreatedAt,
    });
    if (revision && revision !== handoff.source.report_revision) {
      return exportError(409, "复盘已更新，请刷新页面后重新查看学习任务");
    }
    if (taskId && !handoff.tasks.some((task) => task.id === taskId)) {
      return exportError(404, "学习任务不存在或已更新");
    }
    handoff.selected_task_id = taskId;
    const filename = `interview-learning-${id.replace(/[^a-zA-Z0-9_-]/g, "")}.json`;
    return new Response(JSON.stringify(handoff, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...(!verified && { "Content-Disposition": `attachment; filename="${filename}"` }),
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return exportError(503, "暂时无法准备学习任务，请稍后重试");
  }
}
