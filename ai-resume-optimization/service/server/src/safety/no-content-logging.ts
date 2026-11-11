import { DEEPSEEK_MODEL_IDS, isSupportedDashScopeModelId } from '@xiaochengzi/contracts/ai-scenes';

export interface NoContentLogger {
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

const safeKeys = new Set(['requestId', 'licenseId', 'deviceId', 'usageSessionId', 'model', 'provider', 'status', 'latencyMs', 'retryAfterSeconds']);
const safeEvents = new Set(['AI_REQUEST_COMPLETED', 'AI_REQUEST_FAILED', 'AI_REQUEST_CANCELLED']);
const safeModels = new Set<string>(['mock-model', ...DEEPSEEK_MODEL_IDS]);
const safeProviders = new Set(['deepseek', 'mock', 'openai', 'anthropic', 'dashscope']);
const safeStatuses = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT']);

export function createNoContentLogger(sink: (record: Record<string, unknown>) => void = (record) => process.stdout.write(`${JSON.stringify(record)}\n`)): NoContentLogger {
  const write = (level: string, event: string, fields: Record<string, unknown> = {}) => {
    const safe: Record<string, unknown> = { level, event: safeEvents.has(event) ? event : 'UNSAFE_EVENT' };
    for (const [key, value] of Object.entries(fields)) {
      if (!safeKeys.has(key)) continue;
      if (typeof value === 'number' && Number.isFinite(value) && (key === 'latencyMs' || key === 'retryAfterSeconds')) safe[key] = value;
      if (typeof value === 'string' && isSafeValue(key, value)) safe[key] = value;
    }
    sink(safe);
  };
  return { info: (event, fields) => write('info', event, fields), warn: (event, fields) => write('warn', event, fields), error: (event, fields) => write('error', event, fields) };
}

function isSafeValue(key: string, value: string): boolean {
  if (key === 'model') return safeModels.has(value) || isSupportedDashScopeModelId(value);
  if (key === 'provider') return safeProviders.has(value);
  if (key === 'status') return safeStatuses.has(value);
  if (key.endsWith('Id')) return /^(?:r\d+|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(value);
  return false;
}
