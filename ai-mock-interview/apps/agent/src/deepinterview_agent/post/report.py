"""ScoreCard assembly for the WP-7 scoring pipeline.

:func:`generate_report` takes the per-competency scores and the language report
and assembles the final :class:`ScoreCard`:

* ``overall_score`` is the mean of the competency scores, clamped to 0-5 (0.0
  when there are no competencies).
* ``weak_competencies`` is exactly the set of competencies whose band is
  ``weak`` or ``developing`` — the list the Prep Coach loop consumes to decide
  what to teach next. It is a subset of the scorecard's competencies.
* ``model_answers`` and ``question_reviews`` cover answered questions with evidence.
* strengths / weaknesses / next_steps / summary are written by the LLM.
"""

from __future__ import annotations

import asyncio
import re
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict

from ..core.answers import answers_by_question
from ..core.logging import get_logger
from ..shared_models import ModelAnswer, QuestionReview, ReviewFinding, ScoreCard
from .prompts import question_review_prompts, report_summary_prompts, review_audit_prompts
from .structured import complete_score_json

if TYPE_CHECKING:
    from ..core.deps import Deps
    from ..shared_models import CompetencyScore, InterviewContext, LanguageReport

log = get_logger(__name__)

_WEAK_LEVELS = frozenset({"weak", "developing"})
PARTIAL_NARRATIVE_PREFIX = "Partial scorecard:"

# Bound concurrent model-answer drafts (same rationale as the evaluator).
_MAX_CONCURRENT_DRAFTS = 4

_METRIC = re.compile(r"\d+(?:\.\d+)?\s*(?:[%％倍]|毫秒|秒|ms\b|QPS\b|TPS\b|req/s)", re.IGNORECASE)


class _ReportNarrative(BaseModel):
    """Free-text narrative the LLM fills; numeric fields are assembled separately."""

    model_config = ConfigDict(extra="forbid")
    strengths: list[str]
    weaknesses: list[str]
    next_steps: list[str]
    summary: str


async def draft_report_narrative(
    ctx: InterviewContext, comp_scores: list[CompetencyScore], deps: Deps,
) -> _ReportNarrative:
    system, user = report_summary_prompts(ctx, _competency_lines(comp_scores), _overall_score(comp_scores))
    return await complete_score_json(deps, system=system, user=user, schema=_ReportNarrative)


def _overall_score(comp_scores: list[CompetencyScore]) -> float:
    """Mean competency score, clamped to 0-5; 0.0 for an empty list."""
    if not comp_scores:
        return 0.0
    mean = sum(cs.score for cs in comp_scores) / len(comp_scores)
    return max(0.0, min(5.0, mean))


def _weak_competencies(comp_scores: list[CompetencyScore]) -> list[str]:
    """Competencies whose band is weak/developing (de-duplicated, order-preserving)."""
    seen: set[str] = set()
    weak: list[str] = []
    for cs in comp_scores:
        if cs.level in _WEAK_LEVELS and cs.competency not in seen:
            seen.add(cs.competency)
            weak.append(cs.competency)
    return weak


def _coverage_pct(ctx: InterviewContext) -> float:
    """Fraction of planned questions that received a non-empty answer.

    1.0 when nothing was planned (vacuously complete). This is the signal that
    tells a low ``overall_score`` from a short/aborted interview apart from one
    earned by genuinely weak answers.
    """
    total = len(ctx.plan.questions)
    if total == 0:
        return 1.0
    answered_ids = {a.question_id for a in ctx.answers if a.transcript and a.transcript.strip()}
    answered = sum(1 for q in ctx.plan.questions if q.id in answered_ids)
    return answered / total


def _competency_lines(comp_scores: list[CompetencyScore]) -> str:
    if not comp_scores:
        return "- (no competencies scored)"
    return "\n".join(
        f"- {cs.competency}: {cs.score:.1f}/5 ({cs.level}) — {cs.evidence}" for cs in comp_scores
    )


class _AnswerCoachingDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    answer: str
    strengths: list[str]
    expected_points: list[str]
    findings: list[ReviewFinding]
    answer_outline: list[str]


class _QuestionAudit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    question_id: str
    approved_finding_indices: list[int]
    approved_strength_indices: list[int]
    answer_supported: bool
    outline_supported: bool


class _ReviewAudit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    questions: list[_QuestionAudit]


def _reference_framework(question, transcript: str) -> str:
    criteria = "\n".join(f"- {item.description}" for item in question.rubric)
    return (
        "请按真实经历补充以下回答框架。\n"
        "背景与职责：【待补充真实项目背景和个人职责】\n"
        f"已有事实：{transcript}\n"
        f"需要展开的评价要点：\n{criteria}\n"
        "结果与验证：【待补充真实结果、统计口径和验证方法】"
    )


async def draft_question_reviews(
    ctx: InterviewContext,
    deps: Deps,
    *,
    question_ids: set[str] | None = None,
) -> tuple[list[ModelAnswer], list[QuestionReview]]:
    """Review answered questions and reject findings with fabricated quotations."""
    by_question = answers_by_question(ctx.answers)
    answered = [
        (q, by_question[q.id].transcript)
        for q in ctx.plan.questions
        if q.id in by_question and (question_ids is None or q.id in question_ids)
    ]
    semaphore = asyncio.Semaphore(_MAX_CONCURRENT_DRAFTS)

    async def draft(question, transcript):
        async with semaphore:
            try:
                system, user = question_review_prompts(question, ctx.candidate, transcript)
                result = await deps.llm.complete_json(
                    system=system,
                    user=user,
                    schema=_AnswerCoachingDraft,
                )
                if not result.answer.strip():
                    raise ValueError("The reference answer is empty")
                findings = [
                    item
                    for item in result.findings
                    if item.evidence_quote.strip() in transcript
                    and item.evidence_quote.strip()
                    and any(criterion.strip() for criterion in item.success_criteria)
                ]
                if len(findings) != len(result.findings):
                    log.warning("report: rejected ungrounded findings for %s", question.id)
                review = QuestionReview(
                    question_id=question.id,
                    strengths=result.strengths,
                    expected_points=result.expected_points,
                    findings=findings[:3],
                    answer_outline=result.answer_outline,
                )
                reference = result.answer
                source_metrics = {
                    match.group().replace(" ", "") for match in _METRIC.finditer(transcript)
                }
                claimed_metrics = {
                    match.group().replace(" ", "") for match in _METRIC.finditer(reference)
                }
                if claimed_metrics - source_metrics:
                    log.warning(
                        "report: replaced unsupported reference metrics for %s", question.id
                    )
                    reference = _reference_framework(question, transcript)
                return ModelAnswer(question_id=question.id, answer=reference), review
            except Exception:
                log.exception("report: question review failed for %s", question.id)
                return None

    results = await asyncio.gather(*(draft(q, text) for q, text in answered))
    valid = [result for result in results if result is not None]
    if not valid:
        return [], []
    source = {question.id: (question, transcript) for question, transcript in answered}
    audit_input = [
        {
            "question_id": answer.question_id,
            "source_answer": source[answer.question_id][1],
            "confirmed_background": {
                "headline": ctx.candidate.headline,
                "years_experience": ctx.candidate.years_experience,
                "skills": ctx.candidate.skills,
            },
            "reference_answer": answer.answer,
            "review": review.model_dump(),
        }
        for answer, review in valid
    ]
    audit_by_question = {}
    try:
        system, user = review_audit_prompts(audit_input)
        audit = await deps.llm.complete_json(system=system, user=user, schema=_ReviewAudit)
        audit_by_question = {item.question_id: item for item in audit.questions}
    except Exception:
        log.exception("report: independent review check failed")
    models: list[ModelAnswer] = []
    reviews: list[QuestionReview] = []
    for answer, review in valid:
        check = audit_by_question.get(answer.question_id)
        question, transcript = source[answer.question_id]
        if check is None or not check.answer_supported:
            answer = answer.model_copy(
                update={"answer": _reference_framework(question, transcript)}
            )
        models.append(answer)
        if check is None:
            continue
        approved = set(check.approved_finding_indices)
        findings = [
            item.model_copy(
                update={
                    "confidence": "medium" if item.confidence == "high" else item.confidence,
                }
            )
            for index, item in enumerate(review.findings)
            if index in approved
        ]
        reviews.append(
            review.model_copy(
                update={
                    "audit_version": 1,
                    "findings": findings,
                    "strengths": [
                        item
                        for index, item in enumerate(review.strengths)
                        if index in set(check.approved_strength_indices)
                    ],
                    "answer_outline": review.answer_outline
                    if check.outline_supported
                    else [item.description for item in question.rubric],
                }
            )
        )
    return models, reviews


async def generate_report(
    ctx: InterviewContext,
    comp_scores: list[CompetencyScore],
    lang_report: LanguageReport,
    deps: Deps,
) -> ScoreCard:
    """Assemble the final :class:`ScoreCard` from the scored components."""
    overall = _overall_score(comp_scores)
    weak = _weak_competencies(comp_scores)

    timeout = deps.settings.score_stage_timeout_sec
    narrative, coaching = await asyncio.gather(
        asyncio.wait_for(draft_report_narrative(ctx, comp_scores, deps), timeout=timeout),
        asyncio.wait_for(draft_question_reviews(ctx, deps), timeout=timeout),
        return_exceptions=True,
    )
    if isinstance(narrative, BaseException):
        log.warning("report: overall feedback unavailable (%s)", type(narrative).__name__)
        narrative = _ReportNarrative(
            strengths=[], weaknesses=[], next_steps=[],
            summary=f"{PARTIAL_NARRATIVE_PREFIX} overall feedback is temporarily unavailable.",
        )
    if isinstance(coaching, BaseException):
        log.warning("report: per-question feedback unavailable (%s)", type(coaching).__name__)
        coaching = ([], [])
    model_answers, question_reviews = coaching

    return ScoreCard(
        overall_score=overall,
        competency_scores=comp_scores,
        strengths=narrative.strengths,
        weaknesses=narrative.weaknesses,
        weak_competencies=weak,
        model_answers=model_answers,
        question_reviews=question_reviews,
        next_steps=narrative.next_steps,
        language_report=lang_report,
        summary=narrative.summary,
        coverage_pct=_coverage_pct(ctx),
    )
