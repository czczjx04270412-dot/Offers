import type { CatalogJobDetail, CatalogJobSummary, CatalogSearchOrder, CatalogSearchQuery, CatalogSearchResult, CatalogSourcesResult, Job } from '../../contracts/index.ts';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { storedJob } from './jobs.ts';
import { sourceIdentity, type PublicationPolicy } from './publication-policy.ts';
import { publicJobSummary } from './public-job.ts';

export interface CatalogSearchStore {
  search(query: CatalogSearchQuery, order?: CatalogSearchOrder): Promise<CatalogSearchResult>;
  detail(id: string): Promise<CatalogJobDetail | null>;
  sources(): Promise<CatalogSourcesResult>;
}
export class CatalogQueryError extends Error {
  constructor() { super('CATALOG_UNAVAILABLE'); this.name = 'CatalogQueryError'; }
}

/** Prisma's contains uses LIKE: escape wildcard characters so q is always a literal substring. */
export function literalSubstring(value: string): string { return value.replace(/[\\%_]/g, '\\$&'); }

export function publicationWhere(policy: PublicationPolicy): Prisma.JobWhereInput {
  return { visibility: 'published', recruitmentStatus: { notIn: ['closed', 'expired'] },
    source: { is: { OR: policy.sources.map(sourceIdentity) } } };
}
export function searchWhere(query: CatalogSearchQuery, policy: PublicationPolicy): Prisma.JobWhereInput {
  const where: Prisma.JobWhereInput = publicationWhere(policy);
  if (query.city !== undefined) where.cityCodes = { has: query.city };
  if (query.degree !== undefined) where.minimumDegree = query.degree === 'unknown' ? null : query.degree;
  if (query.employmentType !== undefined) where.employmentType = query.employmentType;
  if (query.recruitmentChannel !== undefined) where.recruitmentChannel = query.recruitmentChannel;
  if (query.sourceId !== undefined) where.sourceId = query.sourceId;
  const conditions: Prisma.JobWhereInput[] = [];
  if (query.sourceKind !== undefined) conditions.push({ source: { is: { kind: query.sourceKind } } });
  if (query.industry !== undefined) conditions.push({ OR: query.industry.split(',').map(industry => ({
    reviewedMetadata: { path: ['industry'], equals: industry },
  })) });
  if (conditions.length) where.AND = conditions;
  if (query.q !== undefined) {
    const contains = literalSubstring(query.q);
    where.OR = ['title', 'company', 'responsibilities', 'requirements'].map(field => ({ [field]: { contains, mode: 'insensitive' } }));
  }
  return where;
}
function summary(id: string, job: Job, policy: PublicationPolicy): CatalogJobSummary {
  policy.assertPublishable(job);
  return publicJobSummary(id, job, policy.source(job.sourceId));
}
function detail(id: string, job: Job, policy: PublicationPolicy): CatalogJobDetail {
  return { ...summary(id, job, policy), sourceJobId: job.sourceJobId, responsibilities: job.responsibilities,
    requirements: job.requirements, applicationInstructions: job.applicationInstructions, sourceUrl: job.sourceUrl,
    detailUrl: job.detailUrl, applyUrl: job.applyUrl, applicationMethod: job.applicationMethod };
}

/** Production wiring supplies a reader client only. Queries never import a collector or initiate collection. */
export function createCatalogSearch(client: PrismaClient, policy: PublicationPolicy): CatalogSearchStore {
  async function read<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try {
      return await client.$transaction(async tx => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return operation(tx);
      }, { isolationLevel: 'RepeatableRead', maxWait: 5_000, timeout: 10_000 });
    } catch { throw new CatalogQueryError(); }
  }
  return {
    search: (query, order) => read(async tx => {
      const where = searchWhere(query, policy);
      const total = await tx.job.count({ where });
      const start = (query.page - 1) * query.pageSize;
      const page = (filter: Prisma.JobWhereInput, offset: number, take: number) =>
        tx.job.findMany({ where: filter, orderBy: [{ firstSeenAt: 'desc' }, { id: 'asc' }], skip: offset, take });
      const summarize = (row: Awaited<ReturnType<typeof page>>[number]) => {
        const record = storedJob(row);
        return summary(record.id, record.job, policy);
      };
      if (order) {
        const unapplied = { ...where, id: { notIn: order.appliedJobIds } };
        const unappliedTotal = await tx.job.count({ where: unapplied });
        // The combined list inserts unapplied browser jobs before the applied catalog segment.
        const browserBefore = (index: number) => Math.min(order.unappliedBrowserCount, Math.max(0, index - unappliedTotal));
        const skip = start - browserBefore(start);
        const take = query.pageSize - (browserBefore(start + query.pageSize) - browserBefore(start));
        const first = take > 0 && skip < unappliedTotal ? await page(unapplied, skip, Math.min(take, unappliedTotal - skip)) : [];
        const remaining = take - first.length;
        const appliedOffset = Math.max(0, skip - unappliedTotal);
        const last = remaining > 0 && appliedOffset < total - unappliedTotal
          ? await page({ ...where, id: { in: order.appliedJobIds } }, appliedOffset, remaining) : [];
        return { items: [...first, ...last].map(summarize), total, unappliedTotal, page: query.page, pageSize: query.pageSize };
      }
      const items = (await page(where, start, query.pageSize)).map(summarize);
      return { items, total, page: query.page, pageSize: query.pageSize };
    }),
    detail: id => read(async tx => {
      const row = await tx.job.findFirst({ where: { ...publicationWhere(policy), id } });
      if (!row) return null;
      const record = storedJob(row);
      return detail(record.id, record.job, policy);
    }),
    sources: () => read(async tx => {
      const rows = await tx.source.findMany({ where: { OR: policy.sources.map(sourceIdentity) }, select: { id: true }, orderBy: { id: 'asc' } });
      return { items: rows.map(row => {
        const source = policy.source(row.id);
        return { sourceId: source.sourceId, kind: source.kind, company: source.company, recruitmentChannel: source.recruitmentChannel };
      }) };
    }),
  };
}
