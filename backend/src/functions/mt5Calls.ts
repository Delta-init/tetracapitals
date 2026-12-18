import type { AuthUser } from "../auth/middleware";
import { json, error } from "../lib/response";
import {
  bookMt5Call, callsOfStudent, deskPeople, listMt5Calls, needsMt5, saveMt5Outcome, editMt5Outcome, Mt5CallError, isMt5Desk,
} from "../students/mt5Calls";

/* MT5 calls (2026-12-13; students/mt5Calls.ts): the CS books, the MT5 Desk calls and fills in the account. */

const body = async (req: Request): Promise<any> => req.json().catch(() => ({}));
const fail = (err: unknown) => {
  if (err instanceof Mt5CallError) return error(err.message, err.status);
  throw err;
};
const str = (v: unknown, max = 200) => String(v ?? "").slice(0, max);

/** POST /api/functions/getMt5Needs { days } — onboarded students with no MT5 yet, with their latest call. */
export async function getMt5Needs(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  const days = [0, 7, 30, 90].includes(Number(b?.days)) ? Number(b.days) : 30;
  return json(await needsMt5(user, days));
}

/** POST /api/functions/listMt5Calls { tab: today|upcoming|done, deskId? } */
export async function listMt5CallsFn(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  const tab = ["today", "upcoming", "done"].includes(b?.tab) ? b.tab : "today";
  return json({ ...(await listMt5Calls(user, tab, b?.deskId ? str(b.deskId, 40) : undefined)), desk: isMt5Desk(user) });
}

/** POST /api/functions/listMt5Desk — the people on the MT5 Desk, to book. */
export async function listMt5Desk(_req: Request, user: AuthUser): Promise<Response> {
  if (isMt5Desk(user)) return json({ people: [] });
  return json({ people: await deskPeople() });
}

/** POST /api/functions/getStudentMt5Calls { studentId } */
export async function getStudentMt5Calls(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  if (!b?.studentId) return error("studentId is required", 400);
  return json({ calls: await callsOfStudent(user, str(b.studentId, 40)) });
}

/** POST /api/functions/bookMt5Call { studentId, at (ISO), deskId, note? } */
export async function bookMt5CallFn(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  try {
    return json({ call: await bookMt5Call(user, { studentId: str(b?.studentId, 40), at: str(b?.at, 40), deskId: str(b?.deskId, 40), note: str(b?.note, 500) }) });
  } catch (err) { return fail(err); }
}

/** POST /api/functions/saveMt5CallOutcome { callId, outcome: collected|no_answer|not_ready|wrong_number, login?, server?, email?, note? } */
export async function saveMt5CallOutcome(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  try {
    return json(await saveMt5Outcome(user, {
      callId: str(b?.callId, 40), outcome: str(b?.outcome, 40), login: str(b?.login, 40), server: str(b?.server, 80), email: str(b?.email, 200), note: str(b?.note, 500),
    }));
  } catch (err) { return fail(err); }
}

/** POST /api/functions/editMt5CallOutcome { callId, login?, server?, email?, note? } — correct a collected call. */
export async function editMt5CallOutcome(req: Request, user: AuthUser): Promise<Response> {
  const b = await body(req);
  const opt = (k: string, max: number) => (b && b[k] !== undefined ? str(b[k], max) : undefined);
  try {
    return json(await editMt5Outcome(user, { callId: str(b?.callId, 40), login: opt("login", 40), server: opt("server", 80), email: opt("email", 200), note: opt("note", 500) }));
  } catch (err) { return fail(err); }
}
