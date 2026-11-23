import { readFileSync } from "node:fs";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionViewSchema } from "../lib/session";
import { getLearningChatPath } from "../lib/interview-learning-chat";
import { buildLearningHandoff } from "../lib/learning-handoff";
import { InterviewLearningHandoffSchema } from "../lib/learning-handoff-schema";
import { getUser } from "../lib/supabase/server";
import { GET } from "../app/api/session/[id]/learning/route";
import { POST } from "../app/api/session/[id]/review/route";

vi.mock("../lib/supabase/server", () => ({ getUser: vi.fn() }));

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/interview-review.json", import.meta.url),
    "utf8",
  ),
);
const session = () => SessionViewSchema.parse(structuredClone(fixture));
const params = { params: Promise.resolve({ id: fixture.session_id }) };
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("verified interview learning export", () => {
  const handoff = buildLearningHandoff(session());
  const revision = handoff.source.report_revision;
  const task = handoff.tasks[0]!.id;

  function verifiedRequest(
    params: Record<string, string> = { revision, task },
    host = "127.0.0.1:3001",
  ) {
    const query = new URLSearchParams({ verified: "1", ...params });
    return new Request(
      `http://${host}/mock-interview/api/session/${fixture.session_id}/learning?${query}`,
      { headers: { host, Cookie: "sb-test-auth-token=synthetic" } },
    );
  }

  it("requires a signed-in user when Supabase is configured and only sends that owner to Python", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic-anon-key");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("AGENT_API_URL", "http://127.0.0.1:8000");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    const fetchMock = vi.fn(async () => Response.json(session()));
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(getUser).mockResolvedValue(null);
    expect((await GET(verifiedRequest(), params)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.mocked(getUser).mockResolvedValue({
      id: "owner-a",
    } as Awaited<ReturnType<typeof getUser>>);
    const response = await GET(
      verifiedRequest({ revision, task, user_id: "owner-b" }, "example.com"),
      params,
    );
    expect(response.status).toBe(200);
    expect(InterviewLearningHandoffSchema.parse(await response.json()).selected_task_id).toBe(task);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      `http://127.0.0.1:8000/api/session/${fixture.session_id}/learning-source?user_id=owner-a`,
      expect.objectContaining({
        headers: { "X-History-Secret": "synthetic-secret" },
        redirect: "error",
      }),
    );
  });

  it("requires a revision and explicitly enabled loopback access for anonymous imports", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "false");
    const fetchMock = vi.fn(async () => Response.json(session()));
    vi.stubGlobal("fetch", fetchMock);
    expect((await GET(verifiedRequest({ task }), params)).status).toBe(400);
    expect((await GET(verifiedRequest({ revision, task: " " }), params)).status).toBe(400);
    expect((await GET(verifiedRequest(), params)).status).toBe(403);
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    expect((await GET(verifiedRequest({ revision, task }, "example.com"), params)).status).toBe(403);
    expect((await GET(verifiedRequest(), params)).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    expect((await GET(verifiedRequest({ revision, task, user_id: "owner-b" }), params)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/learning-source$/),
      expect.objectContaining({ headers: { "X-History-Secret": "synthetic-secret" } }),
    );
    expect((await GET(verifiedRequest({ revision: "stale", task }), params)).status).toBe(409);
    expect((await GET(verifiedRequest({ revision, task: "missing" }), params)).status).toBe(404);
  });

  it("exports the full verified report without a selected task", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    const view = { ...session(), created_at: "2026-11-13T12:48:00Z" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(view)));
    const response = await GET(verifiedRequest({ revision }), params);
    expect(response.status).toBe(200);
    const full = InterviewLearningHandoffSchema.parse(await response.json());
    expect(full.selected_task_id).toBeNull();
    expect(full.source.created_at).toBe(view.created_at);
    expect(full.tasks).toEqual(handoff.tasks);
    expect(full.transcript).toEqual(handoff.transcript);
    expect(full.report?.scorecard).toEqual(view.scorecard);
    expect(full.report?.planned_questions).toEqual(view.context?.plan.questions);
  });

  it("opens a record from protected local history when the older API has no learning route", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    const id = `sess_${"1".repeat(32)}`;
    const view = { ...session(), session_id: id };
    const item = {
      session_id: id, status: "complete", created_at: "2026-11-13T12:48:00Z",
      company: null, job_title: null, overall_score: null,
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "Not Found" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({
        items: [{ ...item, session_id: `sess_${"0".repeat(32)}` }], has_more: true,
      }))
      .mockResolvedValueOnce(Response.json({ items: [item], has_more: false }))
      .mockResolvedValueOnce(Response.json(view));
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(verifiedRequest({
      revision: buildLearningHandoff(view).source.report_revision,
    }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(200);
    const full = InterviewLearningHandoffSchema.parse(await response.json());
    expect(full.source.created_at).toBe(item.created_at);
    expect(full.report?.scorecard).toEqual(view.scorecard);
    expect(fetchMock).toHaveBeenNthCalledWith(3,
      expect.stringMatching(/\/api\/sessions\?limit=100&offset=1$/),
      expect.objectContaining({ headers: { "X-History-Secret": "synthetic-secret" }, redirect: "error" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(4,
      expect.stringMatching(new RegExp(`/api/session/${id}$`)),
      expect.not.objectContaining({ headers: expect.anything() }),
    );
  });

  it("requires a local history match before reading the legacy report", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "Not Found" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ items: [], has_more: false }));
    vi.stubGlobal("fetch", fetchMock);
    expect((await GET(verifiedRequest({ revision }), params)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not use local history for account-based requests or an explicit owner denial", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "synthetic-anon-key");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    vi.mocked(getUser).mockResolvedValue({ id: "owner-a" } as Awaited<ReturnType<typeof getUser>>);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "Not Found" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ detail: "Interview source unavailable" }, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    expect((await GET(verifiedRequest({ revision }), params)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect((await GET(verifiedRequest({ revision }), params)).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps denied owner reads and upstream failures without surfacing source details", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("INTERVIEW_HISTORY_SECRET", "synthetic-secret");
    vi.stubEnv("LOCAL_INTERVIEW_HISTORY", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(Response.json({ detail: "private detail" }, { status: 404 }))
        .mockResolvedValueOnce(Response.json({ detail: "private detail" }, { status: 401 }))
        .mockResolvedValueOnce(Response.json({ ...session(), session_id: "wrong-session" })),
    );
    for (const status of [404, 503, 502]) {
      const response = await GET(verifiedRequest(), params);
      expect(response.status).toBe(status);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.text()).not.toContain("private detail");
    }
  });
});

it("accepts only the canonical chat path matching the returned session UUID", () => {
  const sessionUuid = "bf39ae1f-4c80-4c72-aadb-3204b57ef45c";
  const path = `/agent-learning/chat/${sessionUuid}`;
  expect(getLearningChatPath({ data: { sessionUuid, path, reused: false } })).toBe(path);
  for (const badPath of [
    `https://example.com${path}`,
    `//example.com${path}`,
    `${path}?redirect=/setup`,
    "/agent-learning/chat/bc8ab374-5416-4914-85b4-b45fc4d747a0",
    "/agent-learning/chat/../setup",
  ]) {
    expect(getLearningChatPath({ data: { sessionUuid, path: badPath, reused: false } })).toBeNull();
  }
});

describe("evidence-grounded interview learning handoff", () => {
  it("requires an independently checked review before publishing a diagnosis", () => {
    const view = session();
    view.scorecard!.question_reviews![0]!.audit_version = 0;
    const result = buildLearningHandoff(view);
    expect(result.tasks[0]!.basis).toBe("legacy_score");
    expect(result.tasks[0]!.confidence).toBe("low");
  });
  it("keeps the published contract and synthetic example in sync with the source", () => {
    const schema = JSON.parse(
      readFileSync(
        new URL(
          "../../../docs/contracts/interview-learning-v1.schema.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const expected = {
      ...z.toJSONSchema(InterviewLearningHandoffSchema, {
        target: "draft-2020-12",
      }),
      $id: "urn:knowvia:interview-learning:1.0",
      title: "KNOWVIA interview learning handoff 1.0",
    };
    expect(schema).toEqual(expected);
    const example = JSON.parse(
      readFileSync(
        new URL(
          "../../../docs/contracts/interview-learning-v1.example.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    expect(InterviewLearningHandoffSchema.safeParse(example).success).toBe(
      true,
    );
  });
  it("retains all speech and follow-ups, groups the topic, and excludes unanswered questions", () => {
    const view = session();
    const original = JSON.stringify(view);
    const result = buildLearningHandoff(view);
    expect(result).toEqual(buildLearningHandoff(session()));
    expect(JSON.stringify(view)).toBe(original);
    expect(result.coverage).toMatchObject({
      planned: 3,
      answered: 2,
      unassessed_question_ids: ["q2"],
    });
    expect(result.transcript).toHaveLength(7);
    expect(result.evidence[0]!.answer).toBe(
      "我主要看日活。\n\n当时没有固定口径。",
    );
    expect(result.evidence[0]!.turn_indices).toEqual([0, 1, 2, 3]);
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]!.evidence_ids).toEqual(
      result.evidence.map((item) => item.id),
    );
    expect(result.tasks[0]!.skill_id).toBeNull();
    expect(result.integration_status).toBe("prepared");
    expect(result.context).not.toHaveProperty("name");
    expect(result.context.candidate_background).not.toHaveProperty("name");
  });

  it("rejects a fabricated quote and marks legacy score conclusions as needing diagnosis", () => {
    const view = session();
    view.scorecard!.question_reviews![0]!.findings[0]!.evidence_quote =
      "我完全不会产品分析";
    const result = buildLearningHandoff(view);
    expect(result.tasks[0]!).toMatchObject({
      basis: "legacy_score",
      confidence: "low",
      category: "needs_diagnosis",
    });
    expect(
      result.tasks[0]!.observations.every((item) => item.quote === null),
    ).toBe(true);
    expect(result.tasks[0]!.evidence_ids).toHaveLength(2);
  });

  it("supports old saved answers and preserves uncertainty about the actual question", () => {
    const view = session();
    view.transcript = [];
    view.scorecard!.question_reviews = [];
    view.context!.answers.push({
      ...view.context!.answers[0]!,
      transcript: "补充说明。",
    });
    const result = buildLearningHandoff(view);
    expect(result.evidence[0]!).toMatchObject({
      recorded_question: null,
      answer_source: "saved_answer",
    });
    expect(result.evidence[0]!.answer).toContain(
      "模型保存的简要回答\n\n补充说明。",
    );
    expect(result.coverage.transcript_available).toBe(false);
    expect(result.tasks[0]!.confidence).toBe("low");
  });

  it("changes source and task versions when an answer changes", () => {
    const original = buildLearningHandoff(session());
    const changed = session();
    changed.transcript[1]!.text += "我现在可以补充指标口径。";
    const result = buildLearningHandoff(changed);
    expect(result.source.report_revision).not.toBe(
      original.source.report_revision,
    );
    expect(result.tasks[0]!.id).not.toBe(original.tasks[0]!.id);
  });

  it("exports a schema-valid task selection and prevents stale report downloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(session())),
    );
    const handoff = buildLearningHandoff(session());
    const query = `revision=${handoff.source.report_revision}&task=${handoff.tasks[0]!.id}`;
    const response = await GET(
      new Request(`http://localhost/api/session/id/learning?${query}`),
      params,
    );
    expect(response.status).toBe(200);
    const parsed = InterviewLearningHandoffSchema.parse(await response.json());
    expect(parsed.selected_task_id).toBe(handoff.tasks[0]!.id);
    expect(parsed.tasks).toHaveLength(1);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(
      (
        await GET(
          new Request("http://localhost/api/session/id/learning?revision=old"),
          params,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await GET(
          new Request("http://localhost/api/session/id/learning?task=missing"),
          params,
        )
      ).status,
    ).toBe(404);
  });

  it("does not export a sample, an unfinished report, or an invalid source", async () => {
    const view = session();
    view.status = "ready";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(view)),
    );
    expect(
      (await GET(new Request("http://localhost/learning"), params)).status,
    ).toBe(409);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "missing" }, { status: 404 })),
    );
    expect(
      (await GET(new Request("http://localhost/learning"), params)).status,
    ).toBe(404);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: "complete" })),
    );
    expect(
      (await GET(new Request("http://localhost/learning"), params)).status,
    ).toBe(502);
  });

  it("protects paid review requests and forwards the internal credential only to the backend", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("INTERNAL_API_SECRET", "synthetic-secret");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://127.0.0.1:5186");
    const denied = await POST(
      new Request("http://localhost/review", {
        method: "POST",
        headers: { Origin: "https://example.com" },
      }),
      params,
    );
    expect(denied.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    const allowed = await POST(
      new Request("http://localhost/review", {
        method: "POST",
        headers: { Origin: "http://127.0.0.1:5186" },
      }),
      params,
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Internal-Secret": "synthetic-secret",
        }),
      }),
    );
  });
});
