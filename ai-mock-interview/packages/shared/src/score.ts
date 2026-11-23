import { z } from "zod";
import { MasteryLevelSchema } from "./primitives";

export const CompetencyScoreSchema = z.object({
  competency: z.string(),
  score: z.number(),
  evidence: z.string(),
  level: MasteryLevelSchema,
});
export type CompetencyScore = z.infer<typeof CompetencyScoreSchema>;

export const LanguageReportSchema = z.object({
  fluency_score: z.number(),
  filler_word_count: z.number().int(),
  clarity_score: z.number(),
  code_switching_notes: z.string(),
  pronunciation_notes: z.string(),
  summary: z.string(),
});
export type LanguageReport = z.infer<typeof LanguageReportSchema>;

export const ModelAnswerSchema = z.object({
  question_id: z.string(),
  answer: z.string(),
});
export type ModelAnswer = z.infer<typeof ModelAnswerSchema>;

export const ReviewFindingSchema = z.object({
  category: z.enum(["knowledge", "application", "expression"]),
  observation: z.string().min(1),
  evidence_quote: z.string().min(1),
  reason: z.string().min(1),
  suggestion: z.string().min(1),
  learning_goal: z.string().min(1),
  prerequisites: z.array(z.string()),
  diagnostic_question: z.string().min(1),
  practice: z.string().min(1),
  success_criteria: z.array(z.string()),
  confidence: z.enum(["high", "medium", "low"]),
});
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

export const QuestionReviewSchema = z.object({
  question_id: z.string(),
  audit_version: z.number().int().default(0),
  strengths: z.array(z.string()),
  expected_points: z.array(z.string()),
  findings: z.array(ReviewFindingSchema),
  answer_outline: z.array(z.string()),
});
export type QuestionReview = z.infer<typeof QuestionReviewSchema>;

export const ScoreCardSchema = z.object({
  overall_score: z.number(),
  competency_scores: z.array(CompetencyScoreSchema),
  strengths: z.array(z.string()),
  weaknesses: z.array(z.string()),
  weak_competencies: z.array(z.string()),
  model_answers: z.array(ModelAnswerSchema),
  question_reviews: z.array(QuestionReviewSchema).optional(),
  next_steps: z.array(z.string()),
  language_report: LanguageReportSchema,
  summary: z.string(),
  // Fraction of planned questions actually answered (0.0-1.0). Unanswered
  // questions are excluded from overall_score and weak_competencies; this lets
  // consumers tell a short/aborted interview apart from genuinely weak answers.
  // Defaults to 1.0 for scorecards persisted before this field existed.
  coverage_pct: z.number().default(1.0),
});
export type ScoreCard = z.infer<typeof ScoreCardSchema>;
