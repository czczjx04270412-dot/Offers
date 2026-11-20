import { describe, expect, it } from "vitest";
import { resumeFileType } from "@/lib/resume-file";

describe("resume preview file detection", () => {
  it("accepts picker and drag/drop files with missing or generic MIME types", () => {
    expect(resumeFileType({ name: "简历.PDF", type: "" })).toBe("pdf");
    expect(
      resumeFileType({ name: "简历.docx", type: "application/octet-stream" }),
    ).toBe("docx");
    expect(resumeFileType({ name: "resume", type: "application/pdf" })).toBe(
      "pdf",
    );
  });

  it("rejects unsupported files", () => {
    expect(resumeFileType({ name: "photo.png", type: "image/png" })).toBeNull();
    expect(
      resumeFileType({ name: "resume.doc", type: "application/msword" }),
    ).toBeNull();
  });
});
