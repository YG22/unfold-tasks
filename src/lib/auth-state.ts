// Pure rules for deciding who is using the app. "unverified" means the backend could not be asked
// (connection or server error): it is neither a guest nor an account, so no storage may be opened.

export type Auth<U> = { kind: "checking" } | { kind: "in"; user: U } | { kind: "out" } | { kind: "unverified" };
export type AuthProblem = { name?: string | undefined; status?: number | undefined };
export type CheckResult<U> = { user: U | null; error: AuthProblem | null };

/** An answer the backend actually gave that refuses the session (not a connection or server failure). */
function rejected(e: AuthProblem): boolean {
  if (e.name === "AuthSessionMissingError") return true;
  const s = e.status;
  return e.name === "AuthApiError" && typeof s === "number" && s >= 400 && s < 500 && s !== 408 && s !== 429;
}

/** Outcome of one sign-in check. Anything that is not a clear answer stays "unverified". */
export function classifyCheck<U>(r: CheckResult<U>): Auth<U> {
  if (r.user) return { kind: "in", user: r.user };
  if (!r.error || rejected(r.error)) return { kind: "out" };
  return { kind: "unverified" };
}

/** A check result only settles an open question; it never overrides a sign-in or sign-out that happened meanwhile. */
export function applyCheck<U>(prev: Auth<U>, r: CheckResult<U>): Auth<U> {
  return prev.kind === "checking" || prev.kind === "unverified" ? classifyCheck(r) : prev;
}

/**
 * A sign-in event. Only SIGNED_OUT confirms a sign-out: an empty startup event also follows a connection failure.
 * While the question is open, a session event may come from the device's saved copy, so it asks for a new check
 * instead of being trusted.
 */
export function applyEvent<U>(prev: Auth<U>, event: string, user: U | null): { state: Auth<U>; recheck: boolean } {
  if (event === "SIGNED_OUT") return { state: { kind: "out" }, recheck: false };
  if (!user) return { state: prev, recheck: false };
  if (prev.kind === "checking") return { state: prev, recheck: false };
  if (prev.kind === "unverified") return { state: prev, recheck: true };
  return { state: { kind: "in", user }, recheck: false };
}

export type Storage = { kind: "none" } | { kind: "guest" } | { kind: "cloud"; uid: string };

/** Which task storage may be opened. Guest storage only for a confirmed guest or a confirmed account that has not chosen cloud. */
export function storageFor<U extends { id: string }>(auth: Auth<U>, isCloud: (uid: string) => boolean): Storage {
  if (auth.kind === "out") return { kind: "guest" };
  if (auth.kind === "in") return isCloud(auth.user.id) ? { kind: "cloud", uid: auth.user.id } : { kind: "guest" };
  return { kind: "none" };
}
