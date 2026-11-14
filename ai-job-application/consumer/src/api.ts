import { createReader } from './reader';
import type { JobPlatform } from './platforms';
export type { Catalogue, ReaderStatus } from './reader';
export { effectiveFilters, initialFilters, jobLink, sameQuery, salaryConversionDescription, salarySortDescription, type Filters, type Job } from './model';

const readers = { boss: createReader('boss'), liepin: createReader('liepin'), shixiseng: createReader('shixiseng') };
export const { request, listJobs, sessionJobs, restoreCachedJobs, setReaderEnabled, pauseForJobNavigation } = readers.boss;
export const getPlatformReader = (platform: JobPlatform) => readers[platform];
export const restoreAllCachedJobs = async () => { await Promise.all(Object.values(readers).map(reader => reader.restoreCachedJobs())); };
export const allSessionJobs = () => Object.values(readers).flatMap(reader => reader.sessionJobs());
