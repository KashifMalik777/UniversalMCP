/**
 * Retry transient failures with exponential backoff + jitter.
 * Permanent errors (auth failures, rejected recipients) are NOT retried.
 */

const TRANSIENT = [
  "econnreset",
  "econnrefused",
  "etimedout",
  "timeout",
  "eai_again",
  "enotfound",
  "socket",
  "429",
  "too many",
  "try again",
  "temporarily",
  "4.7.0",
  "451",
  "421",
];

const PERMANENT = [
  "invalid credentials",
  "authenticationfailed",
  "535",
  "550",
  "553",
  "no such user",
];

export function isTransient(error: unknown): boolean {
  const m = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (PERMANENT.some((p) => m.includes(p))) return false;
  return TRANSIENT.some((t) => m.includes(t));
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { retries?: number; baseMs?: number; label?: string } = {}
): Promise<T> {
  const retries = options.retries ?? Number(process.env.RETRY_ATTEMPTS ?? 3);
  const baseMs = options.baseMs ?? 500;

  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      if (attempt === retries || !isTransient(error)) throw error;

      // Exponential backoff with jitter: 0.5s, 1s, 2s (+/- 30%)
      const delay = baseMs * Math.pow(2, attempt);
      const jittered = delay * (0.7 + Math.random() * 0.6);
      console.error(
        `[retry] ${options.label ?? "operation"} attempt ${attempt + 1}/${retries} failed, retrying in ${Math.round(jittered)}ms`
      );
      await new Promise((r) => setTimeout(r, jittered));
    }
  }

  throw lastError;
}
