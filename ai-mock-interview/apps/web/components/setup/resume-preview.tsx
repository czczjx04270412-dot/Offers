"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileText } from "lucide-react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";
import { useMessages } from "@/lib/i18n/client";
import { resumeFileType } from "@/lib/resume-file";
import styles from "./resume-preview.module.css";

interface PreviewProps {
  file: File | null;
  text: string;
  error: string | null;
  onChoose: () => void;
}

export function ResumePreview({ file, text, error, onChoose }: PreviewProps) {
  const messages = useMessages().setup;
  const kind = file ? resumeFileType(file) : null;
  return (
    <section className={styles.preview} aria-label={messages.previewTitle}>
      <header className={styles.header}>
        <h3>{messages.previewTitle}</h3>
        {file && <span title={file.name}>{file.name}</span>}
      </header>
      <div className={styles.content}>
        {file && error ? (
          <PreviewError message={error} onChoose={onChoose} />
        ) : file && kind === "pdf" ? (
          <PdfPreview file={file} onChoose={onChoose} />
        ) : file && kind === "docx" ? (
          <DocxPreview file={file} onChoose={onChoose} />
        ) : text.trim() ? (
          <article className={styles.textPaper}>{text}</article>
        ) : (
          <div className={styles.empty}>
            <FileText size={40} strokeWidth={1.3} aria-hidden="true" />
            <p>{messages.previewEmpty}</p>
          </div>
        )}
      </div>
    </section>
  );
}

function PreviewError({
  message,
  onChoose,
}: {
  message: string;
  onChoose: () => void;
}) {
  const messages = useMessages().setup;
  return (
    <div className={styles.feedback} role="alert">
      <p>{message}</p>
      <button type="button" onClick={onChoose}>
        {messages.previewChooseAgain}
      </button>
    </div>
  );
}

function PdfPreview({ file, onChoose }: { file: File; onChoose: () => void }) {
  const messages = useMessages().setup;
  const [result, setResult] = useState<{
    file: File;
    pdf?: PDFDocumentProxy;
    failed?: boolean;
  } | null>(null);
  const [page, setPage] = useState(1);
  const current = result?.file === file ? result : null;

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    setPage(1);
    async function load() {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        const data = await file.arrayBuffer();
        if (cancelled) return;
        task = pdfjs.getDocument({ data });
        const pdf = await task.promise;
        if (!cancelled) setResult({ file, pdf });
      } catch {
        if (!cancelled) setResult({ file, failed: true });
      }
    }
    void load();
    return () => {
      cancelled = true;
      void task?.destroy().catch(() => undefined);
    };
  }, [file]);

  if (current?.failed)
    return (
      <PreviewError message={messages.previewFailed} onChoose={onChoose} />
    );
  if (!current?.pdf)
    return (
      <p className={styles.feedback} role="status">
        {messages.previewLoading}
      </p>
    );
  return (
    <div className={styles.pdf}>
      <nav className={styles.pages} aria-label={messages.previewPages}>
        <button
          type="button"
          disabled={page === 1}
          aria-label={messages.previewPrevious}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft size={18} />
        </button>
        <span>
          {page} / {current.pdf.numPages}
        </span>
        <button
          type="button"
          disabled={page === current.pdf.numPages}
          aria-label={messages.previewNext}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight size={18} />
        </button>
      </nav>
      <PdfPage pdf={current.pdf} pageNumber={page} onChoose={onChoose} />
    </div>
  );
}

function PdfPage({
  pdf,
  pageNumber,
  onChoose,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  onChoose: () => void;
}) {
  const messages = useMessages().setup;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() =>
      setWidth(Math.floor(container.clientWidth)),
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!width) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    setStatus("loading");
    async function render() {
      try {
        const page = await pdf.getPage(pageNumber);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const viewport = page.getViewport({
          scale: width / page.getViewport({ scale: 1 }).width,
        });
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.ceil(viewport.width * ratio);
        canvas.height = Math.ceil(viewport.height * ratio);
        task = page.render({
          canvas,
          viewport,
          transform: [ratio, 0, 0, ratio, 0, 0],
        });
        await task.promise;
        if (!cancelled) setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    }
    void render();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, width]);

  return (
    <div className={styles.pdfScroll}>
      {status === "loading" && (
        <p className={styles.loading} role="status">
          {messages.previewLoading}
        </p>
      )}
      {status === "error" && (
        <PreviewError message={messages.previewFailed} onChoose={onChoose} />
      )}
      <div className={styles.canvasFrame} ref={containerRef}>
        <canvas
          ref={canvasRef}
          data-ready={status === "ready"}
          role="img"
          aria-label={`${messages.previewTitle} · ${pageNumber}`}
        />
      </div>
    </div>
  );
}

const DOCX_DOCUMENT = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">
<style>html{background:#f1f4f8;overflow-y:scroll;overflow-x:hidden}body{margin:0 auto;padding:16px;box-sizing:border-box}section.docx{width:210mm;min-height:297mm;padding:32px;margin:0 auto 16px!important;background:#fff;box-shadow:0 2px 8px #24344714}a{pointer-events:none}*{box-sizing:border-box}</style>
</head><body>`;

function DocxPreview({ file, onChoose }: { file: File; onChoose: () => void }) {
  const messages = useMessages().setup;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [result, setResult] = useState<{
    file: File;
    html?: string;
    failed?: boolean;
  } | null>(null);
  const current = result?.file === file ? result : null;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const { renderAsync } = await import("docx-preview");
        const data = await file.arrayBuffer();
        if (cancelled) return;
        // Render offscreen first so a late result cannot overwrite a newer file.
        const body = document.createElement("div");
        const head = document.createElement("div");
        await renderAsync(data, body, head, {
          inWrapper: false,
          useBase64URL: true,
          renderAltChunks: false,
        });
        if (!cancelled)
          setResult({
            file,
            html:
              DOCX_DOCUMENT +
              head.innerHTML +
              body.innerHTML +
              "</body></html>",
          });
      } catch {
        if (!cancelled) setResult({ file, failed: true });
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [file]);

  function fit() {
    const frame = frameRef.current;
    const body = frame?.contentDocument?.body;
    if (!frame || !body || !frame.clientWidth) return;
    const pages = Array.from(
      body.querySelectorAll<HTMLElement>("section.docx"),
    );
    if (!pages.length) return;
    body.style.zoom = "1";
    const pageWidth = Math.max(...pages.map((page) => page.offsetWidth));
    body.style.width = `${pageWidth + 32}px`;
    const availableWidth = body.ownerDocument.documentElement.clientWidth;
    body.style.zoom = String(Math.min(1, availableWidth / (pageWidth + 32)));
  }

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [current?.html]);

  if (current?.failed)
    return (
      <PreviewError message={messages.previewFailed} onChoose={onChoose} />
    );
  if (!current?.html)
    return (
      <p className={styles.feedback} role="status">
        {messages.previewLoading}
      </p>
    );
  return (
    <iframe
      ref={frameRef}
      className={styles.word}
      title={messages.previewTitle}
      sandbox="allow-same-origin"
      srcDoc={current.html}
      onLoad={fit}
    />
  );
}
