import { publicEnv, serverEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const origin = request.headers.get("origin");
  const allowed = [
    new URL(request.url).origin,
    new URL(publicEnv.appUrl).origin,
  ];
  if (!origin || !allowed.includes(origin))
    return Response.json({ error: "请求来源无效" }, { status: 403 });
  const { id } = await params;
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (serverEnv.internalApiSecret)
      headers["X-Internal-Secret"] = serverEnv.internalApiSecret;
    const response = await fetch(`${serverEnv.agentApiUrl}/api/review`, {
      method: "POST",
      headers,
      body: JSON.stringify({ session_id: id }),
      cache: "no-store",
      signal: AbortSignal.timeout(240_000),
    });
    if (!response.ok)
      return Response.json(
        { error: "详细复盘暂时无法生成，请稍后重试" },
        { status: response.status },
      );
    return Response.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { error: "生成详细复盘超时，请稍后重新查看或重试" },
      { status: 503 },
    );
  }
}
