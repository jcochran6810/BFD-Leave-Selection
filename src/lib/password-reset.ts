// "Forgot your password?" without leaving Leave Selection (owner, 2026-12-16).
//
// Passwords belong to Station Insight, the source of truth, so the request and
// the new password both go there — /api/modules/password-reset/{request,complete},
// called from this site's pages in the person's browser (Station Insight allows
// this origin only, as it does for sign-in). What stays here is the person: the
// emailed link opens THIS site's /reset-password, with the one-time token in the
// #fragment, and the new password is chosen on this site.
//
// "First time signing in?" (owner, 2026-12-16) is the same two calls: the person
// gives the email their administrator put on file (no department code needed with
// an email), Station Insight emails a link to the same /reset-password page, and
// the completion answers whether it was a first-time set-up and how to sign in.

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

/** An email sign-in needs no department code; an identifier (like "ff-1") does. */
export function needsDepartment(login: string): boolean {
  return !login.includes("@");
}

type Failure = { ok: false; error: string; expired?: boolean };
export type RequestAnswer = { ok: true } | Failure;
/**
 * `setup`: this was the person's first-time set-up. `department` and `signInName`:
 * what they type at sign-in (department code; identifier), when Station Insight says.
 * An older Station Insight answers only `{ ok: true }`: then false, null, null.
 */
export type CompleteAnswer = { ok: true; setup: boolean; department: string | null; signInName: string | null } | Failure;

type Reply = { ok?: unknown; error?: unknown; expired?: unknown; setup?: unknown; department?: unknown; sign_in_name?: unknown };

async function post(url: string, body: unknown, fallback: string): Promise<{ ok: true; data: Reply } | Failure> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Reply;
    if (res.ok && data.ok) return { ok: true, data };
    return { ok: false, error: typeof data.error === "string" && data.error ? data.error : fallback, ...(data.expired ? { expired: true } : {}) };
  } catch {
    return { ok: false, error: "Station Insight could not be reached. Check your connection and try again." };
  }
}

/** A short piece of text from Station Insight's answer, or null. */
function shortText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= 100 && !/\p{Cc}/u.test(t) ? t : null;
}

/**
 * Ask Station Insight to email a link that opens this site: a reset, or a first-time
 * set-up. The department code is left out when there is none (an email login).
 */
export async function requestReset(stationInsight: string, department: string | null | undefined, login: string): Promise<RequestAnswer> {
  const code = department?.trim() ?? "";
  const answer = await post(
    `${stationInsight}/api/modules/password-reset/request`,
    code ? { department: code, login } : { login },
    "Could not send a link. Try again.",
  );
  return answer.ok ? { ok: true } : answer;
}

/** Send the link's token and the new password to Station Insight. */
export async function completeReset(stationInsight: string, token: string, password: string): Promise<CompleteAnswer> {
  const answer = await post(`${stationInsight}/api/modules/password-reset/complete`, { token, password }, "Could not set that password. Try again.");
  if (!answer.ok) return answer;
  return {
    ok: true,
    setup: answer.data.setup === true,
    department: shortText(answer.data.department),
    signInName: shortText(answer.data.sign_in_name),
  };
}
