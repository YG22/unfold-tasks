// @ts-nocheck
import { describe, expect, it } from "bun:test";
import { applyCheck, applyEvent, classifyCheck, storageFor, type Auth } from "./auth-state";

const U = { id: "u1" };
const checking: Auth<typeof U> = { kind: "checking" };
const unverified: Auth<typeof U> = { kind: "unverified" };
const signedIn: Auth<typeof U> = { kind: "in", user: U };
const out: Auth<typeof U> = { kind: "out" };
const network = { name: "AuthRetryableFetchError", status: 0 };

describe("sign-in check outcome", () => {
  it("a returned user is signed in", () => {
    expect(classifyCheck({ user: U, error: null })).toEqual(signedIn);
  });
  it("no user and no error is a confirmed sign-out", () => {
    expect(classifyCheck({ user: null, error: null })).toEqual(out);
  });
  it("a missing or explicitly rejected session is a confirmed sign-out", () => {
    expect(classifyCheck({ user: null, error: { name: "AuthSessionMissingError", status: 400 } })).toEqual(out);
    expect(classifyCheck({ user: null, error: { name: "AuthApiError", status: 401 } })).toEqual(out);
    expect(classifyCheck({ user: null, error: { name: "AuthApiError", status: 403 } })).toEqual(out);
  });
  it("a connection error is unverified, not signed out", () => {
    expect(classifyCheck({ user: null, error: network })).toEqual(unverified);
  });
  it("server errors, timeouts, rate limits and unknown failures are unverified", () => {
    for (const error of [
      { name: "AuthRetryableFetchError", status: 502 }, { name: "AuthRetryableFetchError", status: 503 },
      { name: "AuthApiError", status: 500 }, { name: "AuthApiError", status: 429 }, { name: "AuthApiError", status: 408 },
      { name: "AuthUnknownError" }, {},
    ]) expect(classifyCheck({ user: null, error })).toEqual(unverified);
  });
});

describe("retry and recovery", () => {
  it("a retry that still fails stays unverified", () => {
    expect(applyCheck(unverified, { user: null, error: network })).toEqual(unverified);
  });
  it("a retry that succeeds signs in without a reload", () => {
    expect(applyCheck(unverified, { user: U, error: null })).toEqual(signedIn);
  });
  it("a retry that finds no session becomes a normal guest", () => {
    expect(applyCheck(unverified, { user: null, error: null })).toEqual(out);
  });
  it("a late failed check never undoes a sign-in or sign-out that happened meanwhile", () => {
    expect(applyCheck(signedIn, { user: null, error: network })).toEqual(signedIn);
    expect(applyCheck(out, { user: null, error: network })).toEqual(out);
    expect(applyCheck(out, { user: U, error: null })).toEqual(out);
  });
});

describe("sign-in events", () => {
  it("an empty startup event does not sign out an unverified or unchecked user", () => {
    expect(applyEvent(unverified, "INITIAL_SESSION", null)).toEqual({ state: unverified, recheck: false });
    expect(applyEvent(checking, "INITIAL_SESSION", null)).toEqual({ state: checking, recheck: false });
    expect(applyEvent(signedIn, "INITIAL_SESSION", null)).toEqual({ state: signedIn, recheck: false });
  });
  it("SIGNED_OUT always signs out", () => {
    for (const s of [checking, unverified, signedIn, out]) expect(applyEvent(s, "SIGNED_OUT", null).state).toEqual(out);
  });
  it("a saved session seen while unverified asks for a new check instead of being trusted", () => {
    expect(applyEvent(unverified, "SIGNED_IN", U)).toEqual({ state: unverified, recheck: true });
    expect(applyEvent(unverified, "TOKEN_REFRESHED", U)).toEqual({ state: unverified, recheck: true });
  });
  it("a saved session seen during the first check waits for that check", () => {
    expect(applyEvent(checking, "INITIAL_SESSION", U)).toEqual({ state: checking, recheck: false });
  });
  it("signing in through the form and session updates work as before", () => {
    expect(applyEvent(out, "SIGNED_IN", U).state).toEqual(signedIn);
    const U2 = { id: "u1", email: "new" };
    expect(applyEvent(signedIn, "USER_UPDATED", U2).state).toEqual({ kind: "in", user: U2 });
  });
});

describe("guest storage protection", () => {
  const cloud = (uid: string) => uid === "u1";
  it("opens no storage while unverified or still checking", () => {
    expect(storageFor(unverified, cloud)).toEqual({ kind: "none" });
    expect(storageFor(checking, cloud)).toEqual({ kind: "none" });
    expect(storageFor(unverified, () => false)).toEqual({ kind: "none" });
  });
  it("a confirmed guest uses guest storage", () => {
    expect(storageFor(out, cloud)).toEqual({ kind: "guest" });
  });
  it("a confirmed account uses its own cloud copy, or guest storage until cloud is chosen", () => {
    expect(storageFor(signedIn, cloud)).toEqual({ kind: "cloud", uid: "u1" });
    expect(storageFor(signedIn, () => false)).toEqual({ kind: "guest" });
  });
  it("a failed check after a connection error never ends in guest storage", () => {
    expect(storageFor(applyCheck(checking, { user: null, error: network }), cloud).kind).toBe("none");
    expect(storageFor(applyCheck(checking, { user: null, error: { name: "AuthApiError", status: 500 } }), cloud).kind).toBe("none");
  });
});
