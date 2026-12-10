import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { JobSchema, SourceConfigSchema, type Job, type SourceConfig } from '../../contracts/index.ts';
import { array, identifier, instant, object } from '../../contracts/validation.ts';

export const REVIEWED_BATCH_ID = 'official-internships-2026-11-11';
const BatchSchema = object({
  batchId: identifier, inputSha256: identifier, reviewedAt: instant,
  sources: array(SourceConfigSchema, 1), jobs: array(JobSchema, 1),
});

// Checksums and expected identities belong to this reviewed repository registry.
const approvals = [
  { id: REVIEWED_BATCH_ID, file: 'official-internships-2026-11-11.json',
    sha256: '60fbee4f3b99dc19389299f211ceb212c7e478cd55092f90935c7d2e9aea2c69',
    sourceCount: 40, jobCount: 100, kind: 'enterprise', employmentType: 'internship' },
  { id: 'hrss-2026-11-13', file: 'hrss-2026-11-13.json', sha256: 'c41389085576afd70b269d0d691309a197103d68abdf0162ff0c99d71ea32d95',
    sourceCount: 29, jobCount: 500, kind: 'announcement', employmentType: 'full_time' },
  { id: 'official-ai-intern-20261126', file: 'official-ai-intern-20261126.json', sha256: 'd85340c8da9a2bf56bec4cbd241d04e71e7ef40ae3702c501249d46c10ced2f5',
    sourceCount: 29, jobCount: 61, kind: 'enterprise', employmentType: 'internship' },
  { id: 'official-ai-intern-20261126-supplement', file: 'official-ai-intern-20261126-supplement.json', sha256: '83ca2a910e1f7969c6d9fb347c1d7af4e1249c8b55d5b7fad0d39b5d8ffc37b8',
    sourceCount: 4, jobCount: 6, kind: 'enterprise', employmentType: 'internship' },
  { id: 'official-ai-intern-20261126-recrawl', file: 'official-ai-intern-20261126-recrawl.json', sha256: 'cbac37bf4db3911575045e1db82a2421d2617f60a33660fabe1d520448524c8f',
    sourceCount: 12, jobCount: 21, kind: 'enterprise', employmentType: 'internship' },
] as const;
const batches = approvals.map(approval => {
  const raw = readFileSync(new URL(`../../config/reviewed/${approval.file}`, import.meta.url));
  if (createHash('sha256').update(raw).digest('hex') !== approval.sha256) throw new Error('REVIEWED_BATCH_CHANGED');
  const batch = BatchSchema.parse(JSON.parse(raw.toString('utf8')));
  if (batch.batchId !== approval.id || batch.sources.length !== approval.sourceCount || batch.jobs.length !== approval.jobCount ||
      batch.sources.some(source => source.kind !== approval.kind) ||
      batch.jobs.some(job => job.employmentType !== approval.employmentType || job.reviewedMetadata?.batchId !== approval.id)) {
    throw new Error('REVIEWED_BATCH_INVALID');
  }
  return batch;
});
const allSources = batches.flatMap(batch => batch.sources);
const allJobs = batches.flatMap(batch => batch.jobs);
const sources = new Map(allSources.map(source => [source.sourceId, source]));
const jobKey = (job: Pick<Job, 'sourceId' | 'sourceJobId'>) => JSON.stringify([job.sourceId, job.sourceJobId]);
const jobs = new Map(allJobs.map(job => [jobKey(job), job]));
if (sources.size !== allSources.length || jobs.size !== allJobs.length) throw new Error('REVIEWED_BATCH_INVALID');

// Derived filters and observation/publication state may change independently of the reviewed wording.
const reviewedFields = [
  'sourceId', 'sourceJobId', 'company', 'title', 'employmentType', 'recruitmentChannel',
  'responsibilities', 'requirements', 'applicationInstructions', 'sourceUrl', 'detailUrl', 'applyUrl',
  'applicationMethod', 'locationRaw', 'educationRaw', 'salaryRaw', 'publishedAt', 'deadlineAt', 'reviewedMetadata',
] as const;
function reviewedContent(job: Job) {
  return Object.fromEntries(reviewedFields.map(key => [key, job[key] ?? null]));
}

export function reviewedOfficialBatch(batchId: string = REVIEWED_BATCH_ID) {
  const batch = batches.find(item => item.batchId === batchId);
  if (!batch) throw new Error('REVIEWED_BATCH_UNKNOWN');
  return structuredClone(batch);
}

export function reviewedOfficialSources() { return structuredClone(allSources); }

export function hasReviewedSnapshot(job: Job): boolean {
  const approved = jobs.get(jobKey(job));
  return approved !== undefined && isDeepStrictEqual(reviewedContent(job), reviewedContent(approved));
}

export function assertReviewedOfficialJob(job: Job, source: SourceConfig): void {
  const approved = sources.get(source.sourceId);
  const snapshot = jobs.get(jobKey(job));
  if (!approved || !snapshot || !isDeepStrictEqual(source, approved) || !hasReviewedSnapshot(job) ||
      job.evidence.some(evidence => !snapshot.evidence.some(original => original.sourceUrl === evidence.sourceUrl &&
        original.parserVersion === evidence.parserVersion))) {
    throw new Error('REVIEWED_JOB_MISMATCH');
  }
}

for (const job of allJobs) {
  const source = sources.get(job.sourceId);
  if (!source || source.adapter !== 'reviewed-official' || (source.company !== null && source.company !== job.company)) {
    throw new Error('REVIEWED_BATCH_INVALID');
  }
  assertReviewedOfficialJob(job, source);
}
