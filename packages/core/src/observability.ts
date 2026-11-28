import { env } from './env.js';

/**
 * Error reporting without a client dependency.
 *
 * When `SENTRY_DSN` is set, unhandled server errors are posted to Sentry's store
 * endpoint with the documented `X-Sentry-Auth` header. Without a DSN this is a
 * no-op, so nothing is reported anywhere and nothing is faked.
 *
 * Events are throttled: a hot error loop must not turn into a request storm.
 */

type Level = 'error' | 'warning' | 'info';

type Dsn = { host: string; projectId: string; publicKey: string; protocol: string };

let cached: Dsn | null | undefined;
const windowStart = { at: 0, count: 0 };
const MAX_EVENTS_PER_MINUTE = 20;

function parseDsn(value: string): Dsn | null {
  try {
    const url = new URL(value);
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\//, '');
    if (!publicKey || !projectId) return null;
    return { host: url.host, projectId, publicKey, protocol: url.protocol.replace(':', '') };
  } catch {
    return null;
  }
}

export function sentryConfigured(): boolean {
  return Boolean(env.sentryDsn);
}

export async function captureException(error: unknown, context: Record<string, unknown> = {}): Promise<void> {
  if (!env.sentryDsn || env.nodeEnv === 'test') return;
  if (cached === undefined) cached = parseDsn(env.sentryDsn);
  if (!cached) return;

  const now = Date.now();
  if (now - windowStart.at > 60_000) {
    windowStart.at = now;
    windowStart.count = 0;
  }
  if (windowStart.count >= MAX_EVENTS_PER_MINUTE) return;
  windowStart.count += 1;

  const err = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown error');
  const event = {
    timestamp: new Date().toISOString(),
    platform: 'node',
    level: 'error' as Level,
    logger: 'mantis-grid',
    environment: env.nodeEnv,
    release: process.env.APP_RELEASE ?? undefined,
    message: err.message,
    exception: {
      values: [
        {
          type: err.name,
          value: err.message,
          stacktrace: err.stack ? { frames: parseStack(err.stack) } : undefined,
        },
      ],
    },
    extra: context,
  };

  try {
    await fetch(`${cached.protocol}://${cached.host}/api/${cached.projectId}/store/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': [
          'Sentry sentry_version=7',
          `sentry_key=${cached.publicKey}`,
          'sentry_client=mantis-grid/1.0',
        ].join(', '),
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Reporting must never break the request path it is observing.
  }
}

/** Convert V8 stack lines into the frame shape Sentry expects. */
function parseStack(stack: string) {
  return stack
    .split('\n')
    .slice(1, 30)
    .map((line) => line.trim())
    .map((line) => {
      const match = line.match(/^(?:at\s+)?(.*?)\s+\((.*):(\d+):(\d+)\)$/) ?? line.match(/^(?:at\s+)?(.*):(\d+):(\d+)$/);
      if (!match) return { filename: line };
      const hasFunction = match.length === 5;
      return {
        function: hasFunction ? match[1] : '<anonymous>',
        filename: hasFunction ? match[2] : match[1],
        lineno: Number(hasFunction ? match[3] : match[2]),
        colno: Number(hasFunction ? match[4] : match[3]),
      };
    })
    .reverse();
}
