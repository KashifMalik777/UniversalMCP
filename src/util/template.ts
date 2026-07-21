/**
 * Minimal {{placeholder}} templating with a hard guard.
 *
 * The guard exists to prevent the classic "Hi [FIRST NAME]" disaster: if any
 * placeholder is still unfilled after substitution, the send is refused.
 */

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

export function render(
  input: string | undefined,
  vars: Record<string, string> = {}
): string | undefined {
  if (input === undefined) return undefined;

  return input.replace(PLACEHOLDER, (match, key: string) => {
    const value = vars[key];
    return value === undefined || value === "" ? match : value;
  });
}

/** Return the list of placeholders still unfilled across all given strings. */
export function findUnfilled(...parts: (string | undefined)[]): string[] {
  const found = new Set<string>();

  for (const part of parts) {
    if (!part) continue;
    for (const m of part.matchAll(PLACEHOLDER)) {
      found.add(m[1]);
    }
  }

  return [...found];
}
