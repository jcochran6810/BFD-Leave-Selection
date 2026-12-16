// "Forgot your password?" without leaving Leave Selection (owner, 2026-12-16).
//
// Passwords belong to Station Insight, the source of truth, so the request and
// the new password both go there — /api/modules/password-reset/{request,complete},
// called from this site's pages in the person's browser (Station Insight allows
// this origin only, as it does for sign-in). What stays here is the person: the
// emailed link opens THIS site's /reset-password, with the one-time token in the
// #fragment, and the new password is chosen on this site.

/** Station Insight's password rules, shown before sending. Station Insight decides. */
export const PASSWORD_RULES_TEXT =
  "At least 8 characters, including an uppercase letter, a lowercase letter, a number, and a special character (!@#$%^&* etc.).";

export function passwordProblem(password: string): string | null {
  if (password.length < 8) return "Password must be at least 8 characters.";
  if (!/[A-Z]/.test(password)) return "Password must include an uppercase letter.";
  if (!/[a-z]/.test(password)) return "Password must include a lowercase letter.";
  if (!/[0-9]/.test(password)) return "Password must include a number.";
  if (!/[^A-Za-z0-9]/.test(password)) return "Password must include a special character (e.g. !@#$%^&*).";
  return null;
}

/** The one-time token from a reset link's #fragment (`#token=…`), or null. */
export function tokenFromHash(hash: string): string | null {
  const t = new URLSearchParams(hash.replace(/^#/, "")).get("token")?.trim() ?? "";
  return t && t.length <= 400 && /^[A-Za-z0-9._-]+$/.test(t) ? t : null;
}

type Answer = { ok: true } | { ok: false; error: string; expired?: boolean };

async function post(url: string, body: unknown, fallback: string): Promise<Answer> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; expired?: boolean };
    if (res.ok && data.ok) return { ok: true };
    return { ok: false, error: data.error ?? fallback, ...(data.expired ? { expired: true } : {}) };
  } catch {
    return { ok: false, error: "Station Insight could not be reached. Check your connection and try again." };
  }
}

/** Ask Station Insight to email a reset link that opens this site. */
export function requestReset(stationInsight: string, department: string, login: string): Promise<Answer> {
  return post(`${stationInsight}/api/modules/password-reset/request`, { department, login }, "Could not start a password reset. Try again.");
}

/** Send the link's token and the new password to Station Insight. */
export function completeReset(stationInsight: string, token: string, password: string): Promise<Answer> {
  return post(`${stationInsight}/api/modules/password-reset/complete`, { token, password }, "Could not set that password. Try again.");
}
