"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { appPath } from "@/lib/app-path";
import type { Dictionary } from "@/lib/i18n";
import { ensureLearningSession, getLearningChatPath } from "@/lib/interview-learning-chat";

type Labels = Dictionary["review"];
type LearningError = keyof Labels["learningErrors"];
const learningErrors: Partial<Record<number, LearningError>> = {
  401: "signIn",
  403: "disabled",
  404: "unavailable",
  409: "outdated",
  413: "tooLarge",
  428: "cookies",
};

export function OpenInterviewLearning({ sessionId, revision, labels }: {
  sessionId: string;
  revision: string;
  labels: Labels;
}) {
  const [interactive, setInteractive] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<LearningError | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setInteractive(true);
    return () => request.current?.abort();
  }, []);

  async function openLearning() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setOpening(true);
    setError(null);
    try {
      await ensureLearningSession(controller.signal);
      const response = await fetch("/api/agent/interview/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ sessionId, revision }),
        signal: controller.signal,
      });
      if (!response.ok) {
        setError(learningErrors[response.status] ?? "temporary");
        return;
      }
      const path = getLearningChatPath(await response.json());
      if (!path) throw new Error("Unexpected learning chat address");
      if (!controller.signal.aborted) (window.top ?? window).location.assign(path);
    } catch {
      if (!controller.signal.aborted) setError("temporary");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setOpening(false);
    }
  }

  return (
    <div>
      <Button disabled={!interactive || opening} aria-busy={opening} onClick={() => void openLearning()}>
        {opening ? labels.openingLearning : labels.openLearning}
      </Button>
      {error && (
        <p className="mt-2 max-w-60 text-sm text-red-700" role="alert">
          {labels.learningErrors[error]}
          {error === "signIn" && (
            <a className="ml-1 underline" href={appPath(`/login?next=${encodeURIComponent(`/report/${sessionId}`)}`)}>
              {labels.signIn}
            </a>
          )}
        </p>
      )}
    </div>
  );
}
