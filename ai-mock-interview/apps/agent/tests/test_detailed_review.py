"""Review enrichment preserves scores, source evidence and safe retries."""

import asyncio
import json
from pathlib import Path

from fastapi.testclient import TestClient

from deepinterview_agent.api import score as score_api
from deepinterview_agent.app import create_app
from deepinterview_agent.core.deps import build_deps
from deepinterview_agent.post.report import draft_question_reviews
from deepinterview_agent.shared_models import InterviewContext, PrepRequest, ScoreCard

FIXTURE = Path(__file__).resolve().parents[2] / "web/test/fixtures/interview-review.json"


def approve_audit(schema):
    return schema.model_validate(
        {
            "questions": [
                {
                    "question_id": qid,
                    "approved_finding_indices": [0, 1, 2],
                    "approved_strength_indices": [0, 1, 2],
                    "answer_supported": True,
                    "outline_supported": True,
                }
                for qid in ("q1", "q3")
            ]
        }
    )


def prepare(monkeypatch):
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    deps = build_deps()
    sid = asyncio.run(
        deps.repo.create_session(
            PrepRequest(
                cv_url="Synthetic resume",
                jd_text="Synthetic role",
                company="Example",
                language_mode={"primary": "zh", "mixed": False},
            )
        )
    )
    ctx = InterviewContext.model_validate(data["context"])
    ctx.session_id = sid
    card = ScoreCard.model_validate(data["scorecard"])
    card.question_reviews = []
    asyncio.run(deps.repo.save_context(sid, ctx))
    asyncio.run(deps.repo.save_transcript(sid, data["transcript"]))
    asyncio.run(deps.repo.save_scorecard(sid, card))
    asyncio.run(deps.repo.update_status(sid, "complete"))
    monkeypatch.setattr(score_api, "build_deps", lambda: deps)
    return sid, deps, data, card


def test_enrichment_preserves_scores_and_is_idempotent(monkeypatch):
    sid, deps, data, original = prepare(monkeypatch)
    calls = []
    review = data["scorecard"]["question_reviews"][0]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            calls.append(kwargs["user"])
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in review.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "以真实经历补充指标口径和验证方法。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    with TestClient(create_app()) as client:
        first = client.post("/api/review", json={"session_id": sid})
        assert first.status_code == 200
        card = first.json()["scorecard"]
        for key in (
            "overall_score",
            "competency_scores",
            "weak_competencies",
            "coverage_pct",
            "language_report",
        ):
            assert card[key] == original.model_dump()[key]
        assert {item["question_id"] for item in card["question_reviews"]} == {"q1", "q3"}
        assert card["question_reviews"][0]["findings"]
        assert card["question_reviews"][1]["findings"] == []
        assert "我主要看日活。" in calls[0] and "当时没有固定口径。" in calls[0]
        assert "模型保存的简要回答" not in calls[0]
        assert client.post("/api/review", json={"session_id": sid}).json() == first.json()
        assert len(calls) == 2
        previous = ScoreCard.model_validate(card)
        for item in previous.question_reviews:
            item.audit_version = 0
        asyncio.run(deps.repo.save_scorecard(sid, previous))
        upgraded = client.post("/api/review", json={"session_id": sid}).json()["scorecard"]
        assert len(upgraded["question_reviews"]) == 2
        assert all(item["audit_version"] == 1 for item in upgraded["question_reviews"])
        assert len(calls) == 4


def test_partial_generation_retries_only_missing_question(monkeypatch):
    sid, deps, data, original = prepare(monkeypatch)
    attempts = []
    fail_second = True
    review = data["scorecard"]["question_reviews"][0]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            second = "我会比较不同渠道的留存。" in kwargs["user"]
            attempts.append(second)
            if second and fail_second:
                raise RuntimeError("synthetic failure")
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in review.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "合成参考回答。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    with TestClient(create_app()) as client:
        first = client.post("/api/review", json={"session_id": sid})
        assert first.status_code == 200
        assert len(first.json()["scorecard"]["question_reviews"]) == 1
        fail_second = False
        second = client.post("/api/review", json={"session_id": sid})
        assert len(second.json()["scorecard"]["question_reviews"]) == 2
    assert attempts == [False, True, True]
    assert second.json()["scorecard"]["overall_score"] == original.overall_score


def test_generation_failure_does_not_replace_saved_report(monkeypatch):
    sid, deps, _, original = prepare(monkeypatch)

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            raise RuntimeError("synthetic provider failure")

    monkeypatch.setattr(deps, "llm", Model())
    with TestClient(create_app()) as client:
        assert client.post("/api/review", json={"session_id": sid}).status_code == 503
        assert client.post("/api/review", json={"session_id": "missing"}).status_code == 404
    saved = asyncio.run(deps.repo.get_session_view(sid))
    assert saved.scorecard == original
    assert saved.status == "complete"


def test_changed_report_is_not_overwritten_by_an_older_generation(monkeypatch):
    sid, deps, data, original = prepare(monkeypatch)
    review = data["scorecard"]["question_reviews"][0]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            await deps.repo.save_scorecard(
                sid, original.model_copy(update={"summary": "Updated elsewhere"})
            )
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in review.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "合成参考回答。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    with TestClient(create_app()) as client:
        assert client.post("/api/review", json={"session_id": sid}).status_code == 409
    assert asyncio.run(deps.repo.get_session_view(sid)).scorecard.summary == "Updated elsewhere"


def test_unanswered_question_has_no_coaching_and_empty_quote_is_rejected(monkeypatch):
    _, deps, data, _ = prepare(monkeypatch)
    ctx = InterviewContext.model_validate(data["context"])
    review = data["scorecard"]["question_reviews"][0]
    review["findings"][0]["evidence_quote"] = "不存在的原话"

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in review.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "合成参考回答。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    models, reviews = asyncio.run(draft_question_reviews(ctx, deps))
    assert {item.question_id for item in models} == {"q1", "q3"}
    assert all(not item.findings for item in reviews)


def test_reference_metrics_require_source_evidence(monkeypatch):
    _, deps, data, _ = prepare(monkeypatch)
    ctx = InterviewContext.model_validate(data["context"])
    review = data["scorecard"]["question_reviews"][0]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return approve_audit(kwargs["schema"])
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in review.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "我将系统延迟降低40%。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    models, _ = asyncio.run(draft_question_reviews(ctx, deps, question_ids={"q1"}))
    assert "待补充真实结果" in models[0].answer
    assert "降低40%" not in models[0].answer
    ctx.answers[0].transcript = "我将系统延迟降低40%。"
    models, _ = asyncio.run(draft_question_reviews(ctx, deps, question_ids={"q1"}))
    assert models[0].answer == "我将系统延迟降低40%。"


def test_independent_audit_filters_diagnosis_and_unsupported_reference(monkeypatch):
    _, deps, data, _ = prepare(monkeypatch)
    ctx = InterviewContext.model_validate(data["context"])
    ctx.answers[0].transcript = "我主要看日活。"
    draft = data["scorecard"]["question_reviews"][0]
    draft["findings"] = [
        {**draft["findings"][0], "observation": "基于转写错字的错误评价。"},
        {**draft["findings"][0], "observation": "尚未说明口径，先补充确认。", "confidence": "high"},
    ]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                return kwargs["schema"].model_validate(
                    {
                        "questions": [
                            {
                                "question_id": "q1",
                                "approved_finding_indices": [1, 99],
                                "approved_strength_indices": [],
                                "answer_supported": False,
                                "outline_supported": False,
                            }
                        ]
                    }
                )
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in draft.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "我主导了没有来源支持的项目。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    models, reviews = asyncio.run(draft_question_reviews(ctx, deps, question_ids={"q1"}))
    assert len(reviews[0].findings) == 1
    assert reviews[0].findings[0].observation == "尚未说明口径，先补充确认。"
    assert reviews[0].findings[0].confidence == "medium"
    assert reviews[0].strengths == []
    assert "没有来源支持的项目" not in models[0].answer
    assert "待补充真实项目背景" in models[0].answer


def test_audit_failure_keeps_existing_report_for_retry(monkeypatch):
    sid, deps, data, original = prepare(monkeypatch)
    draft = data["scorecard"]["question_reviews"][0]

    class Model:
        async def complete_json(self, **kwargs):
            if kwargs["schema"].__name__ == "_ReviewAudit":
                raise RuntimeError("synthetic audit outage")
            return kwargs["schema"].model_validate(
                {
                    **{
                        key: value
                        for key, value in draft.items()
                        if key not in {"question_id", "audit_version"}
                    },
                    "answer": "合成回答。",
                }
            )

    monkeypatch.setattr(deps, "llm", Model())
    with TestClient(create_app()) as client:
        assert client.post("/api/review", json={"session_id": sid}).status_code == 503
    assert asyncio.run(deps.repo.get_session_view(sid)).scorecard == original
