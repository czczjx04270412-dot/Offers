"""``POST /api/score`` — score a completed interview session."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..core.answers import answers_by_question
from ..core.deps import build_deps
from ..post import _scoring_lock, run_score
from ..post.report import draft_question_reviews
from ..shared_models import ScoreRequest, ScoreResponse

router = APIRouter()


@router.post("/api/score", response_model=ScoreResponse)
async def score(req: ScoreRequest) -> ScoreResponse:
    scorecard = await run_score(req, build_deps())
    return ScoreResponse(session_id=req.session_id, scorecard=scorecard)


@router.post("/api/review", response_model=ScoreResponse)
async def enrich_review(req: ScoreRequest) -> ScoreResponse:
    """Fill missing question reviews while preserving the original assessment."""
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
        if not missing:
            return ScoreResponse(session_id=req.session_id, scorecard=view.scorecard)
        ctx = view.context.model_copy(update={"answers": list(answers.values())})
        models, reviews = await draft_question_reviews(ctx, deps, question_ids=missing)
        if not reviews:
            raise HTTPException(503, "Detailed review generation is temporarily unavailable")
        current = await deps.repo.get_session_view(req.session_id)
        if current is None or current != view:
            raise HTTPException(409, "The interview changed; reload before trying again")
        by_question = {answer.question_id: answer for answer in view.scorecard.model_answers}
        by_question.update({answer.question_id: answer for answer in models})
        by_review = {review.question_id: review for review in view.scorecard.question_reviews}
        by_review.update({review.question_id: review for review in reviews})
        updated = view.scorecard.model_copy(
            update={
                "model_answers": list(by_question.values()),
                "question_reviews": list(by_review.values()),
            }
        )
        await deps.repo.save_scorecard(req.session_id, updated)
        return ScoreResponse(session_id=req.session_id, scorecard=updated)
