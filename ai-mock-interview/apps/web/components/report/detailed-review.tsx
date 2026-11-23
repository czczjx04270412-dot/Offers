"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ScoreCard } from "@deepinterview/shared";
import { appPath } from "@/lib/app-path";
import type { Dictionary } from "@/lib/i18n";
import type {
  InterviewLearningHandoff,
  InterviewLearningTask,
} from "@/lib/learning-handoff-schema";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import styles from "./detailed-review.module.css";

type Labels = Dictionary["review"];
type Evidence = InterviewLearningHandoff["evidence"][number];

function QuestionSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const contentId = useId();
  useEffect(() => setInteractive(true), []);
  return (
    <section className={styles.question}>
      <button
        type="button"
        className={styles.questionToggle}
        aria-expanded={expanded}
        aria-controls={contentId}
        disabled={!interactive}
        onClick={() => setExpanded((current) => !current)}
      >
        <span aria-hidden>{expanded ? "−" : "+"}</span>
        {title}
      </button>
      <div id={contentId} hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}

function Points({ title, values }: { title: string; values: string[] }) {
  if (!values.length) return null;
  return (
    <section className={styles.points}>
      <h4>{title}</h4>
      <ul>
        {values.map((value, index) => (
          <li key={index}>{value}</li>
        ))}
      </ul>
    </section>
  );
}

export function GenerateReviewButton({
  sessionId, labels, repair = false,
}: { sessionId: string; labels: Labels; repair?: boolean }) {
  const router = useRouter();
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState(false);

  async function generate() {
    setGenerating(true);
    setGenerationError(false);
    try {
      const response = await fetch(
        appPath(`/api/session/${encodeURIComponent(sessionId)}/review`),
        { method: "POST" },
      );
      if (!response.ok) throw new Error("Review generation failed");
      router.refresh();
    } catch {
      setGenerationError(true);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <>
      <button
        className={buttonClasses({ variant: "out" })}
        type="button"
        disabled={generating}
        onClick={generate}
      >
        {generating ? labels.generating : repair ? labels.repair : labels.generate}
      </button>
      {generationError && <p className={styles.error} role="alert">{labels.generationError}</p>}
    </>
  );
}

export function DetailedReview({
  sessionId,
  revision,
  evidence,
  tasks,
  scorecard,
  labels,
  showGenerate,
}: {
  sessionId: string;
  revision: string;
  evidence: Evidence[];
  tasks: InterviewLearningTask[];
  scorecard: ScoreCard;
  labels: Labels;
  showGenerate: boolean;
}) {
  const [interactive, setInteractive] = useState(false);
  const [selected, setSelected] = useState<InterviewLearningTask | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const taskTrigger = useRef<HTMLButtonElement | null>(null);
  const reviews = (scorecard.question_reviews ?? []).filter(
    (review) => review.audit_version === 1,
  );
  const incomplete = evidence.some(
    (item) =>
      !reviews.some((review) => review.question_id === item.question_id),
  );

  useEffect(() => setInteractive(true), []);

  useEffect(() => {
    if (!selected) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
      taskTrigger.current?.focus();
    };
  }, [selected]);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          <CardDescription>{labels.description}</CardDescription>
          {showGenerate && incomplete && <GenerateReviewButton sessionId={sessionId} labels={labels} />}
        </CardHeader>
        <CardContent className="pb-6">
          {evidence.map((item) => {
            const review = reviews.find(
              (review) => review.question_id === item.question_id,
            );
            const reference = scorecard.model_answers.find(
              (answer) => answer.question_id === item.question_id,
            );
            return (
              <QuestionSection
                key={item.id}
                title={item.recorded_question || item.planned_question}
              >
                <div className={styles.questionBody}>
                  {!item.recorded_question && (
                    <p className={styles.note}>{labels.legacy}</p>
                  )}
                  <section className={styles.points}>
                    <h4>{labels.yourAnswer}</h4>
                    <p className={styles.answer}>{item.answer}</p>
                  </section>
                  <Points
                    title={labels.expected}
                    values={
                      review?.expected_points.length
                        ? review.expected_points
                        : item.rubric.map(
                            (rubric) => rubric.description || rubric.criterion,
                          )
                    }
                  />
                  {review ? (
                    <>
                      <Points
                        title={labels.strengths}
                        values={review.strengths}
                      />
                      {review.findings.map((finding, index) => (
                        <section className={styles.finding} key={index}>
                          <h4>{finding.observation}</h4>
                          <blockquote>{finding.evidence_quote}</blockquote>
                          <h5>{labels.why}</h5>
                          <p>{finding.reason}</p>
                          <h5>{labels.suggestion}</h5>
                          <p>{finding.suggestion}</p>
                          <Points
                            title={labels.goals}
                            values={[finding.learning_goal]}
                          />
                          <Points
                            title={labels.exercises}
                            values={[finding.practice]}
                          />
                          <Points
                            title={labels.criteria}
                            values={finding.success_criteria}
                          />
                        </section>
                      ))}
                      {!review.findings.length && (
                        <p className={styles.note}>{labels.noFindings}</p>
                      )}
                      <Points
                        title={labels.outline}
                        values={review.answer_outline}
                      />
                    </>
                  ) : (
                    <p className={styles.note}>{labels.noDiagnosis}</p>
                  )}
                  {reference && (
                    <section className={styles.points}>
                      <h4>{labels.reference}</h4>
                      <p className={styles.answer}>{reference.answer}</p>
                    </section>
                  )}
                </div>
              </QuestionSection>
            );
          })}
        </CardContent>
      </Card>
      <Card className="mt-4" id="interview-learning-tasks">
        <CardHeader>
          <CardTitle>{labels.tasksTitle}</CardTitle>
          <CardDescription>{labels.tasksDescription}</CardDescription>
        </CardHeader>
        <CardContent className="pb-6">
          {!tasks.length && <p className={styles.note}>{labels.noTasks}</p>}
          {tasks.map((task) => (
            <article key={task.id} className={styles.task}>
              <div>
                <h3>{task.topic}</h3>
                <p className={styles.note}>
                  {labels.categories[task.category]} ·{" "}
                  {task.priority === "high"
                    ? labels.priorityHigh
                    : labels.priorityMedium}{" "}
                  ·{" "}
                  {task.confidence === "low"
                    ? labels.confidenceLow
                    : task.confidence === "high"
                      ? labels.confidenceHigh
                      : labels.confidenceMedium}
                </p>
                <ul>
                  {task.learning_goals.map((goal, index) => (
                    <li key={index}>{goal}</li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                className={buttonClasses({ variant: "out" })}
                disabled={!interactive}
                onClick={(event) => {
                  taskTrigger.current = event.currentTarget;
                  setSelected(task);
                }}
              >
                {labels.taskButton}
              </button>
            </article>
          ))}
        </CardContent>
      </Card>
      <dialog
        ref={dialogRef}
        className={styles.dialog}
        aria-labelledby="interview-learning-title"
        onCancel={() => setSelected(null)}
        onClose={() => setSelected(null)}
      >
        {selected && (
          <>
            <header>
              <h2 id="interview-learning-title">{selected.topic}</h2>
              <button type="button" onClick={() => setSelected(null)}>
                {labels.close}
              </button>
            </header>
            <div className={styles.dialogBody}>
              {selected.observations.map((observation, index) => (
                <section key={index} className={styles.finding}>
                  <h3>{observation.observation}</h3>
                  {observation.quote && (
                    <blockquote>{observation.quote}</blockquote>
                  )}
                  <p>{observation.reason}</p>
                  <p>{observation.suggestion}</p>
                </section>
              ))}
              <Points title={labels.goals} values={selected.learning_goals} />
              <Points
                title={labels.prerequisites}
                values={selected.prerequisites}
              />
              <Points
                title={labels.diagnostic}
                values={selected.diagnostic_questions}
              />
              <Points title={labels.exercises} values={selected.exercises} />
              <Points
                title={labels.criteria}
                values={selected.success_criteria}
              />
              <section className={styles.points}>
                <h4>{labels.evidence}</h4>
                {evidence
                  .filter((item) => selected.evidence_ids.includes(item.id))
                  .map((item) => (
                    <QuestionSection
                      key={item.id}
                      title={item.recorded_question || item.planned_question}
                    >
                      <div className={styles.questionBody}>
                        <p className={styles.answer}>{item.answer}</p>
                        <Points
                          title={labels.expected}
                          values={item.rubric.map(
                            (rubric) => rubric.description || rubric.criterion,
                          )}
                        />
                      </div>
                    </QuestionSection>
                  ))}
              </section>
            </div>
            <footer>
              <a
                className={buttonClasses()}
                href={appPath(
                  `/api/session/${encodeURIComponent(sessionId)}/learning?revision=${revision}&task=${encodeURIComponent(selected.id)}`,
                )}
              >
                {labels.download}
              </a>
            </footer>
          </>
        )}
      </dialog>
    </>
  );
}
