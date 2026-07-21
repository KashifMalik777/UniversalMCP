/**
 * Shared result helpers so every tool speaks the same language.
 *
 * Rule: never fail silently. Every failure returns an explicit
 * { success: false, error_code, detail } payload and is flagged as an MCP
 * error, so a caller (or a scheduled run) always gets a loud signal.
 */

export interface ToolTextResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  [key: string]: unknown;
}

/** Successful, human-readable result. */
export function ok(text: string): ToolTextResult {
  return { content: [{ type: "text", text }] };
}

/** Successful result carrying structured data alongside readable text. */
export function okData(
  text: string,
  data: Record<string, unknown>
): ToolTextResult {
  return {
    content: [
      {
        type: "text",
        text: `${text}\n\n${JSON.stringify(
          { success: true, ...data },
          null,
          2
        )}`,
      },
    ],
  };
}

/** Explicit, loud failure. */
export function fail(
  errorCode: string,
  detail: string,
  extra: Record<string, unknown> = {}
): ToolTextResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify(
          { success: false, error_code: errorCode, detail, ...extra },
          null,
          2
        ),
      },
    ],
  };
}

/**
 * Map a thrown error onto a stable error_code so callers can branch on it
 * instead of string-matching free text.
 */
export function classifyError(
  error: unknown,
  context: "imap" | "smtp" | "general" = "general"
): { code: string; detail: string } {
  const detail =
    error instanceof Error ? error.message : String(error ?? "unknown error");
  const m = detail.toLowerCase();
  const scope = context === "smtp" ? "SMTP" : context === "imap" ? "IMAP" : "";

  if (
    m.includes("invalid credentials") ||
    m.includes("authenticationfailed") ||
    m.includes("auth") && m.includes("fail") ||
    m.includes("535")
  ) {
    return { code: `${scope || "AUTH"}_AUTH_FAILED`.replace(/^_/, ""), detail };
  }

  if (
    m.includes("econnrefused") ||
    m.includes("enotfound") ||
    m.includes("eai_again") ||
    m.includes("ehostunreach") ||
    m.includes("enetunreach")
  ) {
    return {
      code: `${scope || "NETWORK"}_CONNECTION_FAILED`.replace(/^_/, ""),
      detail,
    };
  }

  if (m.includes("etimedout") || m.includes("timeout")) {
    return { code: `${scope || "NETWORK"}_TIMEOUT`.replace(/^_/, ""), detail };
  }

  if (m.includes("certificate") || m.includes("tls") || m.includes("ssl")) {
    return { code: `${scope || "NETWORK"}_TLS_ERROR`.replace(/^_/, ""), detail };
  }

  if (m.includes("mailbox") && m.includes("exist")) {
    return { code: "MAILBOX_NOT_FOUND", detail };
  }

  if (m.includes("550") || m.includes("recipient") || m.includes("rejected")) {
    return { code: "RECIPIENT_REJECTED", detail };
  }

  return { code: `${scope || "UNKNOWN"}_ERROR`.replace(/^_/, ""), detail };
}

/** Wrap a tool handler so any thrown error becomes a structured failure. */
export async function guard(
  context: "imap" | "smtp" | "general",
  fn: () => Promise<ToolTextResult>
): Promise<ToolTextResult> {
  try {
    return await fn();
  } catch (error) {
    // SendBlockedError carries its own stable code + structured data.
    if (
      error instanceof Error &&
      error.name === "SendBlockedError" &&
      "code" in error
    ) {
      const e = error as Error & { code: string; data?: Record<string, unknown> };
      console.error(`[${e.code}]`, e.message);
      return fail(e.code, e.message, e.data ?? {});
    }

    const { code, detail } = classifyError(error, context);
    console.error(`[${code}]`, detail);
    return fail(code, detail);
  }
}
