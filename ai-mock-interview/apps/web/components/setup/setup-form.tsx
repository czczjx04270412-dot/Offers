"use client";

// Modified for KNOWVIA responsive preparation on 2026-11-15.

import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import {
  LANGUAGES,
  type Language,
  type LanguageMode,
} from "@deepinterview/shared";
import { startSession } from "@/app/setup/actions";
import { appPath } from "@/lib/app-path";
import { DEFAULT_PERSONA_ID } from "@/lib/personas";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { SetupWizard } from "@/components/setup/setup-wizard";
import { resumeFileType } from "@/lib/resume-file";

const OFFERED: Language[] = (
  ["en", "vi", "es", "zh", "fr", "de", "ja"] as Language[]
).filter((l) => (LANGUAGES as readonly string[]).includes(l));

type Step = { key: string; label: string };

// Friendly client-side minimums. The backend is the real guard — these just
// block obviously-empty / garbage-short submits with a helpful nudge.
const MIN_JD_CHARS = 40;
const MIN_CV_CHARS = 30;
// Max CV file size. Matches the /api/upload ceiling; also keeps the no-R2
// data-URL fallback (base64 is ~+33%) under the Next server-action body limit.
const MAX_CV_BYTES = 10 * 1024 * 1024;

// One-click sample inputs for fast testing / demos. Each is a matched CV + JD +
// company so the prep pipeline gets a coherent pair. Pure UX sugar — clicking a
// sample just fills the form fields; nothing is submitted.
const SAMPLES = [
  { id: "backend", company: "Stripe" },
  { id: "frontend", company: "Vercel" },
  { id: "ml", company: "OpenAI" },
] as const;

export function SetupForm({ r2Configured }: { r2Configured: boolean }) {
  const router = useRouter();
  const messages = useMessages();
  const locale = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [cvText, setCvText] = useState("");
  const [jdText, setJdText] = useState("");
  const [company, setCompany] = useState("");
  const [primary, setPrimary] = useState<Language>(
    locale === "zh" ? "zh" : "en",
  );
  const [mixed, setMixed] = useState(false);
  const [personaId, setPersonaId] = useState(DEFAULT_PERSONA_ID);

  const [submitting, setSubmitting] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // --- Client-side input validation (friendly; backend is the real guard) ---
  // CV is satisfied by a chosen file (length unknown synchronously) OR pasted
  // text of at least MIN_CV_CHARS. JD must be present + reasonably long.
  // Company is optional.
  const cvLen = cvText.trim().length;
  const jdLen = jdText.trim().length;
  const cvError = !file
    ? cvLen === 0
      ? t(messages, "setup.needCv")
      : cvLen < MIN_CV_CHARS
        ? t(messages, "setup.cvTooShort").replace(
            "{count}",
            String(MIN_CV_CHARS),
          )
        : null
    : file.size > MAX_CV_BYTES
      ? t(messages, "setup.cvTooLarge").replace(
          "{count}",
          String(Math.floor(MAX_CV_BYTES / (1024 * 1024))),
        )
      : !resumeFileType(file)
        ? t(messages, "setup.cvUnsupported")
        : null;
  const jdError =
    jdLen === 0
      ? t(messages, "setup.needJd")
      : jdLen < MIN_JD_CHARS
        ? t(messages, "setup.jdTooShort").replace(
            "{count}",
            String(MIN_JD_CHARS),
          )
        : null;
  const canSubmit = !cvError && !jdError && !submitting;

  // Fill the form with a matched sample (testing / demo). Clears any chosen file
  // so the pasted sample CV text is what gets submitted.
  function loadSample(s: (typeof SAMPLES)[number]) {
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    setCvText(messages.samples[s.id].cv);
    setJdText(messages.samples[s.id].jd);
    setCompany(s.company);
    setError(null);
  }

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      setFile(dropped);
      setCvText("");
    }
  }, []);

  /**
   * Read a file as a base64 `data:` URL of its RAW bytes (no R2 configured).
   * The agent base64-decodes this and parses the real document (PDF/DOCX) —
   * unlike `file.text()`, which mangles binary formats into garbage.
   */
  function fileToDataUrl(f: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () =>
        reject(reader.error ?? new Error(t(messages, "setup.readFailed")));
      reader.readAsDataURL(f);
    });
  }

  /** Upload the chosen file to R2 (presign → PUT) and return its public URL. */
  async function uploadToR2(f: File): Promise<string> {
    const res = await fetch(appPath("/api/upload"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: f.name,
        content_type: f.type || "application/octet-stream",
        size: f.size,
      }),
    });
    if (!res.ok) throw new Error(t(messages, "setup.uploadNotReady"));
    const { uploadUrl, publicUrl } = (await res.json()) as {
      uploadUrl: string;
      publicUrl: string;
    };
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": f.type || "application/octet-stream" },
      body: f,
    });
    if (!put.ok) throw new Error(t(messages, "setup.uploadFailed"));
    return publicUrl;
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    // Client-side validation. CV can be a file OR pasted text; JD required +
    // min length; company is optional. Surface the validation error and bail.
    if (cvError || jdError) {
      setError(cvError || jdError);
      return;
    }

    setSubmitting(true);
    setActiveStep(0);

    try {
      // CV resolution: upload only when a file is chosen AND R2 is configured.
      // Otherwise pass the pasted text directly as cv_url — the prep pipeline
      // treats a non-URL cv_url as the document itself (offline-friendly).
      let cv_url: string;
      if (file && r2Configured) {
        cv_url = await uploadToR2(file);
      } else if (file) {
        // File chosen but no storage — send the RAW bytes as a base64 data URL
        // so the agent can parse the real document (NOT file.text(), which
        // turns a PDF/DOCX into binary garbage).
        cv_url = await fileToDataUrl(file);
      } else {
        cv_url = cvText.trim();
      }

      setActiveStep(1);
      const language_mode: LanguageMode = { primary, mixed };
      const result = await startSession({
        cv_url,
        jd_text: jdText.trim(),
        company: company.trim(),
        language_mode,
      });

      if (!result.ok) {
        // Required-auth distribution and the session expired mid-form →
        // sign back in, then return to setup.
        if (result.reason === "auth_required") {
          router.push("/login?next=/setup");
          return;
        }
        setError(result.error);
        setSubmitting(false);
        return;
      }

      setActiveStep(2);
      // Carry the chosen persona forward (PrepRequest has no persona field yet;
      // WP-2 will persist it server-side). Query param keeps P1 stateless.
      // Route to the prep screen — it polls the agent, shows the agents
      // working, then the "what we found" bento, then hands off to /interview.
      router.push(
        `/session/${result.session_id}${
          personaId ? `?persona=${encodeURIComponent(personaId)}` : ""
        }`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t(messages, "common.error"),
      );
      setSubmitting(false);
    }
  }

  const steps: Step[] = [
    { key: "cv", label: t(messages, "setup.stepCv") },
    { key: "company", label: t(messages, "setup.stepCompany") },
    { key: "plan", label: t(messages, "setup.stepPlan") },
  ];

  if (submitting) {
    const researching = t(messages, "setup.researching").replace(
      "{company}",
      company.trim() || t(messages, "setup.targetCompany"),
    );
    return (
      <Card className="mt-8">
        <CardContent className="flex flex-col items-center gap-5 py-12 text-center">
          <Spinner className="h-6 w-6" label={t(messages, "common.loading")} />
          <p className="serif text-xl text-ink">{researching}</p>
          <ol className="flex flex-col gap-2 text-left">
            {steps.map((s, i) => (
              <li
                key={s.key}
                className={cn(
                  "flex items-center gap-2 text-[13px]",
                  i < activeStep
                    ? "text-ok"
                    : i === activeStep
                      ? "text-ink"
                      : "text-faint",
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    i < activeStep
                      ? "bg-ok"
                      : i === activeStep
                        ? "bg-accent"
                        : "bg-line",
                  )}
                />
                {s.label}
              </li>
            ))}
          </ol>
          {error && (
            <p className="text-[13px] text-ink-soft" role="alert">
              {error}
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <SetupWizard
        resume={{
          file,
          text: cvText,
          error: cvError,
          onChoose: () => fileInputRef.current?.click(),
          onRemove: () => {
            setFile(null);
            if (fileInputRef.current) fileInputRef.current.value = "";
          },
          onDrop,
        }}
        job={{ text: jdText, error: jdError, onTextChange: setJdText }}
        settings={{ company, primary, mixed }}
        languages={OFFERED}
        onSaveSettings={(value) => {
          setCompany(value.company);
          setPrimary(value.primary);
          setMixed(value.mixed);
        }}
        personaId={personaId}
        onPersonaChange={setPersonaId}
        onSample={(id) =>
          loadSample(SAMPLES.find((sample) => sample.id === id)!)
        }
        onSubmit={onSubmit}
        canSubmit={canSubmit}
        error={error}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="hidden"
        onChange={(event) => {
          const selected = event.target.files?.[0];
          if (!selected) return;
          setFile(selected);
          setCvText("");
        }}
      />
    </>
  );
}
