import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface GatewayRateLimiter {
  readonly kind: 'memory' | 'redis';
  allow(dimensions: readonly string[], maxRequestsPerWindow: number, windowMs: number): Promise<boolean> | boolean;
  ping?(): Promise<void>;
  close?(): Promise<void>;
}

interface RateWindow {
  startedAt: number;
  count: number;
}

export class MemoryGatewayRateLimiter implements GatewayRateLimiter {
  readonly kind = 'memory' as const;
  private readonly windows = new Map<string, RateWindow>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  allow(dimensions: readonly string[], maxRequestsPerWindow: number, windowMs: number): boolean {
    validateInput(dimensions, maxRequestsPerWindow, windowMs);
    const now = this.now();
    const next: Array<{ key: string; window: RateWindow }> = [];
    for (const dimension of dimensions) {
      const current = this.windows.get(dimension);
      if (!current || now - current.startedAt >= windowMs) {
        next.push({ key: dimension, window: { startedAt: now, count: 1 } });
        continue;
      }
      if (current.count >= maxRequestsPerWindow) return false;
      next.push({ key: dimension, window: { startedAt: current.startedAt, count: current.count + 1 } });
    }
    for (const item of next) this.windows.set(item.key, item.window);
    return true;
  }
}

const ATOMIC_RATE_LIMIT_SCRIPT = `
local max = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
for _, key in ipairs(KEYS) do
  local current = tonumber(redis.call('GET', key) or '0')
  if current >= max then return 0 end
end
for _, key in ipairs(KEYS) do
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('PEXPIRE', key, ttl) end
end
return 1
`;

export class RedisGatewayRateLimiter implements GatewayRateLimiter {
  readonly kind = 'redis' as const;

  constructor(private readonly redis: Redis, private readonly keyPrefix = 'xiaochengzi:gateway:rate:{gateway-rate}:') {
    if (!/^[-A-Za-z0-9:{}_]{1,100}$/.test(keyPrefix) || !/\{[-A-Za-z0-9_]+\}/.test(keyPrefix)) throw new Error('gateway rate-limit key prefix is invalid');
  }

  async allow(dimensions: readonly string[], maxRequestsPerWindow: number, windowMs: number): Promise<boolean> {
    validateInput(dimensions, maxRequestsPerWindow, windowMs);
    const keys = dimensions.map((dimension) => `${this.keyPrefix}${createHash('sha256').update(dimension, 'utf8').digest('hex')}`);
    try {
      const result = await this.redis.eval(ATOMIC_RATE_LIMIT_SCRIPT, keys.length, ...keys, String(maxRequestsPerWindow), String(windowMs));
      return Number(result) === 1;
    } catch {
      throw new GatewayRateLimiterError('DEPENDENCY_UNAVAILABLE', 'gateway rate limiter is unavailable');
    }
  }

  async ping(): Promise<void> {
    try {
      await this.redis.ping();
    } catch {
      throw new GatewayRateLimiterError('DEPENDENCY_UNAVAILABLE', 'gateway rate limiter is unavailable');
    }
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

export class GatewayRateLimiterError extends Error {
  constructor(readonly code: 'DEPENDENCY_UNAVAILABLE', message: string) {
    super(message);
    this.name = 'GatewayRateLimiterError';
  }
}

function validateInput(dimensions: readonly string[], maxRequestsPerWindow: number, windowMs: number): void {
  if (!Array.isArray(dimensions) || dimensions.length < 1 || dimensions.length > 16 || dimensions.some((dimension) => typeof dimension !== 'string' || dimension.length < 1 || dimension.length > 512)) throw new Error('gateway rate-limit dimensions are invalid');
  if (!Number.isSafeInteger(maxRequestsPerWindow) || maxRequestsPerWindow < 1 || maxRequestsPerWindow > 100_000) throw new Error('gateway rate-limit maximum is invalid');
  if (!Number.isSafeInteger(windowMs) || windowMs < 1_000 || windowMs > 86_400_000) throw new Error('gateway rate-limit window is invalid');
}
