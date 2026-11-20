import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/health/route";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("interview readiness follows the real agent API", () => {
  it("keeps existing metadata when the configured agent responds ready", async () => {
    vi.stubEnv("AGENT_API_URL", "http://127.0.0.1:8000");
    const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      wp: "WP-0",
      services: { web: true, agent: true },
    });
    expect(fetcher).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/health",
      expect.objectContaining({
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  for (const [label, upstream] of [
    ["HTTP failure", Response.json({ ok: true }, { status: 503 })],
    ["unready agent", Response.json({ ok: false })],
    ["missing readiness", Response.json({})],
    ["invalid JSON", new Response("invalid-json")],
  ] as const) {
    it(`rejects ${label}`, async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(upstream.clone()));
      const response = await GET();
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        ok: false,
        services: { web: true, agent: false },
      });
    });
  }

  it("reports connection failures without exposing upstream error details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("private upstream details")),
    );
    const response = await GET();
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("private");
  });
});
