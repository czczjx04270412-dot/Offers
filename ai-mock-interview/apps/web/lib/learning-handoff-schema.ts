import { z } from "zod";
import { PlannedQuestionSchema, ScoreCardSchema } from "@deepinterview/shared";

const Texts = z.array(z.string());
export const LearningEvidenceSchema = z.object({
  id: z.string(),
  question_id: z.string(),
  recorded_question: z.string().nullable(),
  planned_question: z.string(),
  answer: z.string(),
  answer_source: z.enum(["transcript", "saved_answer"]),
  turn_indices: z.array(z.number().int().nonnegative()),
  competency: z.string(),
  rubric: z.array(
    z.object({
      criterion: z.string(),
      description: z.string(),
      weight: z.number(),
    }),
  ),
});

export const InterviewLearningTaskSchema = z.object({
  id: z.string(),
  topic: z.string(),
  category: z.enum([
    "knowledge",
    "application",
    "expression",
    "needs_diagnosis",
  ]),
  priority: z.enum(["high", "medium"]),
  confidence: z.enum(["high", "medium", "low"]),
  basis: z.enum(["question_review", "legacy_score"]),
  skill_id: z.string().nullable(),
  evidence_ids: Texts,
  observations: z.array(
    z.object({
      evidence_id: z.string(),
      quote: z.string().nullable(),
      observation: z.string(),
      reason: z.string(),
      suggestion: z.string(),
    }),
  ),
  learning_goals: Texts,
  prerequisites: Texts,
  diagnostic_questions: Texts,
  exercises: Texts,
  success_criteria: Texts,
});
export type InterviewLearningTask = z.infer<typeof InterviewLearningTaskSchema>;

export const InterviewLearningHandoffSchema = z.object({
  schema_version: z.literal("1.0"),
  id: z.string(),
  integration_status: z.literal("prepared"),
  selected_task_id: z.string().nullable(),
  source: z.object({
    module: z.literal("mock-interview"),
    session_id: z.string(),
    report_revision: z.string(),
    report_path: z.string(),
    created_at: z.string().nullish(),
  }),
  context: z.object({
    role: z.string(),
    company: z.string(),
    seniority: z.string(),
    job_description: z.string(),
    requirements: Texts,
    responsibilities: Texts,
    assessment_limits: Texts,
    candidate_background: z.object({
      headline: z.string(),
      skills: Texts,
      years_experience: z.number(),
      seniority: z.string(),
    }),
  }),
  coverage: z.object({
    planned: z.number().int(),
    answered: z.number().int(),
    unassessed_question_ids: Texts,
    transcript_available: z.boolean(),
  }),
  transcript: z.array(
    z.object({
      source_index: z.number().int().nonnegative(),
      role: z.enum(["assistant", "user"]),
      text: z.string(),
      question_id: z.string(),
    }),
  ),
  evidence: z.array(LearningEvidenceSchema),
  tasks: z.array(InterviewLearningTaskSchema),
  report: z.object({
    planned_questions: PlannedQuestionSchema.array(),
    scorecard: ScoreCardSchema,
  }).optional(),
});
export type InterviewLearningHandoff = z.infer<
  typeof InterviewLearningHandoffSchema
>;
