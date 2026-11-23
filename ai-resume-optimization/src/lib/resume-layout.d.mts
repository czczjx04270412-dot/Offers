export interface ResumeLayout {
  pages: 1 | 2
  extraChars: number
}

export function resumeBodySize(value: string): number
export function resumeBodyLimits(layout: ResumeLayout, blocks: readonly { blockId: string; body: string }[]): Record<string, number>
export function resumeLayoutIssue(original: string, candidate: string, limit?: number): string | undefined
