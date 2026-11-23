"""``POST /api/score`` — score a completed interview session."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..core.answers import answers_by_question
from ..core.deps import build_deps
from ..post import _guarded, _scoring_lock, evaluate, run_score
from ..post.report import (
    PARTIAL_NARRATIVE_PREFIX,
    _overall_score,
    _weak_competencies,
    draft_question_reviews,
    draft_report_narrative,
)
from ..shared_models import ScoreRequest, ScoreResponse

router = APIRouter()


@router.post("/api/score", response_model=ScoreResponse)
async def score(req: ScoreRequest) -> ScoreResponse:
    scorecard = await run_score(req, build_deps())
    return ScoreResponse(session_id=req.session_id, scorecard=scorecard)


@router.post("/api/review", response_model=ScoreResponse)
async def enrich_review(req: ScoreRequest) -> ScoreResponse:
    """Fill missing report sections from the saved interview."""
    deps = build_deps()
    async with _scoring_lock(req.session_id):
        view = await deps.repo.get_session_view(req.session_id)
        if view is None:
            raise HTTPException(404, "Interview not found")
        if view.status != "complete" or view.context is None or view.scorecard is None:
            raise HTTPException(409, "A completed interview report is required")
        answers = answers_by_question(view.context.answers, view.transcript)
        planned_ids = {question.id for question in view.context.plan.questions}
        reviewed = {
            review.question_id
            for review in view.scorecard.question_reviews
            if review.audit_version == 1
        }
        missing = (set(answers) & planned_ids) - reviewed
        scorecard = view.scorecard
        missing_competencies = {
            question.target_competency
            for question in view.context.plan.questions
            if question.id in answers
        } - {score.competency for score in scorecard.competency_scores}
        needs_narrative = scorecard.summary.startswith(PARTIAL_NARRATIVE_PREFIX)
        if not (missing or missing_competencies or needs_narrative):
            return ScoreResponse(session_id=req.session_id, scorecard=view.scorecard)
        ctx = view.context.model_copy(update={"answers": list(answers.values())})
        timeout = deps.settings.score_stage_timeout_sec
        updates = {}
        if missing_competencies:
            scores = await _guarded(
                evaluate(ctx, deps, competencies=missing_competencies),
                label="repair_competencies", timeout=timeout,
            )
            if scores:
                combined = scorecard.competency_scores + scores
                updates.update(
                    competency_scores=combined,
                    overall_score=_overall_score(combined),
                    weak_competencies=_weak_competencies(combined),
                )
        if needs_narrative or "competency_scores" in updates:
            narrative = await _guarded(
                draft_report_narrative(ctx, updates.get("competency_scores", scorecard.competency_scores), deps),
                label="repair_narrative", timeout=timeout,
            )
            if narrative:
                updates.update(narrative.model_dump())
        if missing:
            coaching = await _guarded(
                draft_question_reviews(ctx, deps, question_ids=missing),
                label="repair_question_reviews", timeout=timeout,
            )
            if coaching and coaching[1]:
                models, reviews = coaching
                by_question = {answer.question_id: answer for answer in scorecard.model_answers}
                by_question.update({answer.question_id: answer for answer in models})
                by_review = {review.question_id: review for review in scorecard.question_reviews}
                by_review.update({review.question_id: review for review in reviews})
                updates.update(model_answers=list(by_question.values()), question_reviews=list(by_review.values()))
        if not updates:
            raise HTTPException(503, "Detailed review generation is temporarily unavailable")
        current = await deps.repo.get_session_view(req.session_id)
        if current is None or current != view:
            raise HTTPException(409, "The interview changed; reload before trying again")
        updated = scorecard.model_copy(update=updates)
        await deps.repo.save_scorecard(req.session_id, updated)
        return ScoreResponse(session_id=req.session_id, scorecard=updated)
