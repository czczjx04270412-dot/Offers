import { createHash } from "node:crypto";
import { appPath } from "./app-path";
import type { SessionView } from "./session";
import type { ReviewFinding } from "@deepinterview/shared";
import {
  InterviewLearningHandoffSchema,
  type InterviewLearningHandoff,
  type InterviewLearningTask,
} from "./learning-handoff-schema";

function hash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 24);
}

const unique = (values: string[]) => [
  ...new Set(values.filter((value) => value.trim())),
];

/** A deterministic export of the saved source. Translation never changes its evidence. */
export function buildLearningHandoff(
  view: SessionView,
): InterviewLearningHandoff {
  const ctx = view.context;
  const scorecard = view.scorecard;
  if (view.status !== "complete" || !ctx || !scorecard) {
    throw new Error("A completed interview report is required");
  }
  const transcript: InterviewLearningHandoff["transcript"] = [];
  view.transcript.forEach((turn, index) => {
    if (
      (turn.role === "assistant" || turn.role === "user") &&
      turn.text.trim()
    ) {
      transcript.push({
        source_index: index,
        role: turn.role,
        text: turn.text,
        question_id: turn.question_id,
      });
    }
  });
  const context = {
    role: ctx.job.title,
    company: ctx.job.company_name,
    seniority: ctx.job.seniority,
    job_description: ctx.job.raw_text,
    requirements: ctx.job.must_have,
    responsibilities: ctx.job.responsibilities,
    assessment_limits: [
      "若回答来自语音转写，含混术语需先与用户确认。",
      "文字记录可用于分析回答思路与说明的完整性，发音和口音需要原始音频才能判断。",
    ],
    candidate_background: {
      headline: ctx.candidate.headline,
      skills: ctx.candidate.skills,
      years_experience: ctx.candidate.years_experience,
      seniority: ctx.candidate.seniority,
    },
  };
  const reportRevision = hash({
    context,
    questions: ctx.plan.questions,
    answers: ctx.answers,
    transcript,
    scorecard: {
      ...scorecard,
      question_reviews: scorecard.question_reviews ?? [],
    },
  });
  const evidence: InterviewLearningHandoff["evidence"] = [];
  for (const question of ctx.plan.questions) {
    const turns = transcript.filter((turn) => turn.question_id === question.id);
    const speech = turns
      .filter((turn) => turn.role === "user")
      .map((turn) => turn.text.trim());
    const saved = unique(
      ctx.answers
        .filter((answer) => answer.question_id === question.id)
        .map((answer) => answer.transcript.trim()),
    );
    const answer = (speech.length ? speech : saved).join("\n\n");
    if (!answer.trim()) continue;
    evidence.push({
      id: `evidence_${hash([view.session_id, question.id, turns, answer])}`,
      question_id: question.id,
      recorded_question:
        turns.find((turn) => turn.role === "assistant")?.text ?? null,
      planned_question:
        question.text.zh ||
        question.text.en ||
        Object.values(question.text)[0] ||
        "",
      answer,
      answer_source: speech.length ? "transcript" : "saved_answer",
      turn_indices: turns.map((turn) => turn.source_index),
      competency: question.target_competency,
      rubric: question.rubric,
    });
  }
  const tasks = new Map<string, InterviewLearningTask>();
  const scores = new Map(
    scorecard.competency_scores.map((score) => [score.competency, score]),
  );
  const isWeak = (competency: string) => {
    const score = scores.get(competency);
    return (
      score?.level === "weak" ||
      score?.level === "developing" ||
      scorecard.weak_competencies.includes(competency)
    );
  };

  function addFinding(item: (typeof evidence)[number], finding: ReviewFinding) {
    if (
      !finding.evidence_quote.trim() ||
      !item.answer.includes(finding.evidence_quote.trim()) ||
      !finding.success_criteria.some((value) => value.trim())
    )
      return;
    const key = JSON.stringify([item.competency, finding.category]);
    let task = tasks.get(key);
    if (!task) {
      task = {
        id: `learning_${hash([view.session_id, reportRevision, key])}`,
        topic: item.competency,
        category: finding.category,
        priority: isWeak(item.competency) ? "high" : "medium",
        confidence: finding.confidence,
        basis: "question_review",
        skill_id: null,
        evidence_ids: [],
        observations: [],
        learning_goals: [],
        prerequisites: [],
        diagnostic_questions: [],
        exercises: [],
        success_criteria: [],
      };
      tasks.set(key, task);
    }
    if (finding.confidence === "low" || task.confidence === "low")
      task.confidence = "low";
    else if (finding.confidence === "medium") task.confidence = "medium";
    task.evidence_ids = unique([...task.evidence_ids, item.id]);
    task.observations.push({
      evidence_id: item.id,
      quote: finding.evidence_quote.trim(),
      observation: finding.observation,
      reason: finding.reason,
      suggestion: finding.suggestion,
    });
    task.learning_goals = unique([
      ...task.learning_goals,
      finding.learning_goal,
    ]);
    task.prerequisites = unique([
      ...task.prerequisites,
      ...finding.prerequisites,
    ]);
    task.diagnostic_questions = unique([
      ...task.diagnostic_questions,
      finding.diagnostic_question,
    ]);
    task.exercises = unique([...task.exercises, finding.practice]);
    task.success_criteria = unique([
      ...task.success_criteria,
      ...finding.success_criteria,
    ]);
  }

  for (const review of scorecard.question_reviews ?? []) {
    if (review.audit_version !== 1) continue;
    const item = evidence.find(
      (item) => item.question_id === review.question_id,
    );
    if (item) review.findings.forEach((finding) => addFinding(item, finding));
  }

  // Older reports have score evidence but no structured diagnosis. Preserve that uncertainty.
  for (const item of evidence) {
    if (
      !isWeak(item.competency) ||
      [...tasks.values()].some(
        (task) =>
          task.topic === item.competency && task.basis === "question_review",
      )
    )
      continue;
    const key = JSON.stringify([item.competency, "needs_diagnosis"]);
    let task = tasks.get(key);
    if (!task) {
      task = {
        id: `learning_${hash([view.session_id, reportRevision, key])}`,
        topic: item.competency,
        category: "needs_diagnosis",
        priority: "high",
        confidence: "low",
        basis: "legacy_score",
        skill_id: null,
        evidence_ids: [],
        observations: [],
        learning_goals: [],
        prerequisites: [],
        diagnostic_questions: [],
        exercises: [],
        success_criteria: [],
      };
      tasks.set(key, task);
    }
    const criteria = item.rubric.map(
      (rubric) => rubric.description || rubric.criterion,
    );
    task.evidence_ids.push(item.id);
    task.observations.push({
      evidence_id: item.id,
      quote: null,
      observation:
        scores.get(item.competency)?.evidence ||
        "现有评分提示本项回答需要进一步核对。",
      reason: "这份报告缺少逐题诊断，需要通过原回答和补充练习确认具体原因。",
      suggestion: "先对照本题评价要点补充回答，再确定学习起点。",
    });
    task.learning_goals = unique([
      ...task.learning_goals,
      ...criteria,
      `能够结合真实项目完整回答与${item.competency}相关的面试问题。`,
    ]);
    task.diagnostic_questions.push(
      `请重新说明这道题的关键做法，并补充你作出选择的依据。题目为${item.recorded_question || item.planned_question}`,
    );
    task.exercises = unique([
      ...task.exercises,
      "重新组织本题回答，逐项覆盖评价要点，用真实经历或明确标注的假设案例练习。",
    ]);
    task.success_criteria = unique([
      ...task.success_criteria,
      ...criteria,
      "能够说明做法、选择依据和验证结果，并区分真实经历与假设案例。",
    ]);
  }
  const sortedTasks = [...tasks.values()].sort(
    (a, b) =>
      (scores.get(a.topic)?.score ?? 3) - (scores.get(b.topic)?.score ?? 3),
  );
  for (const task of sortedTasks) {
    task.evidence_ids = unique([
      ...task.evidence_ids,
      ...evidence
        .filter((item) => item.competency === task.topic)
        .map((item) => item.id),
    ]);
  }
  return InterviewLearningHandoffSchema.parse({
    schema_version: "1.0",
    id: `handoff_${hash([view.session_id, reportRevision])}`,
    integration_status: "prepared",
    selected_task_id: null,
    source: {
      module: "mock-interview",
      session_id: view.session_id,
      report_revision: reportRevision,
      report_path: appPath(`/report/${encodeURIComponent(view.session_id)}`),
      created_at: view.created_at ?? null,
    },
    context,
    coverage: {
      planned: ctx.plan.questions.length,
      answered: evidence.length,
      unassessed_question_ids: ctx.plan.questions
        .filter(
          (question) =>
            !evidence.some((item) => item.question_id === question.id),
        )
        .map((question) => question.id),
      transcript_available: transcript.length > 0,
    },
    transcript,
    evidence,
    tasks: sortedTasks,
    report: { planned_questions: ctx.plan.questions, scorecard },
  });
}
