import { col } from "../db";
import type { AuthUser } from "../auth/middleware";
import { toObjectId } from "../lib/id";
import { notify } from "../lib/notify";
import { isAdminRole } from "../lib/roles";
import { getDownlineIds } from "../lib/scope";
import { csManagerReach } from "../lib/userLocation";
import { IS_STUDENT } from "./notStudent";
import { keepMt5, mt5LoginOf, MT5_LOGIN } from "./mt5";
import { takeNext } from "./intake";
import { creditMt5Collected } from "./mt5DeskCommission";

/* ────────────────────────────────────────────────────────────────────────────
   MT5 calls (the user, 2026-12-13): a new student is onboarded with no MT5
   account yet. Their CS books a call for it — a date and time (Dubai) and a
   person on the MT5 Desk. Only the CS side books (the student's CS, their CS
   Manager or team leader, admins). The MT5 Desk — a role of its own, made at
   startup like the Sales role, that sees nothing else in the portal — gets
   "My MT5 calls", a reminder 15 minutes before and one at the time, calls the
   student and says how it went:
     - Got the account: the MT5 login (kept as the student's, as everywhere —
       never another student's), its server and the MT5 email; the CS is told;
     - No answer / Not ready / Wrong number: back to the CS to book again,
       with the reason; the CS is told.
   Booking again replaces the open one. Nothing here is a password.
──────────────────────────────────────────────────────────────────────────── */

export const MT5_DESK_ROLE = "mt5_desk";
/** On the MT5 Desk: the MT5 Desk role, or Broker Admin + MT5 Desk (2026-12-16) — who signs in as a broker admin and
 *  keeps the stored role on `role_key` (auth/middleware.ts). */
export const DESK_ROLES = [MT5_DESK_ROLE, "broker_mt5_desk"];
export const isMt5Desk = (u: { app_role?: unknown; role_key?: unknown } | null | undefined) =>
  u?.app_role === MT5_DESK_ROLE || u?.role_key === "broker_mt5_desk";

const CALLS = "mt5_calls";
const MINUTE = 60_000;
/** A time a few minutes gone (the form was open a while) is still a booking. */
const PAST_GRACE_MS = 5 * MINUTE;
const SOON_MS = 15 * MINUTE;
const LATE_MS = 60 * MINUTE;

export type Mt5CallStatus = "booked" | "collected" | "sent_back" | "replaced";
export const SEND_BACK = { no_answer: "No answer", not_ready: "Not ready", wrong_number: "Wrong number" } as const;
export type SendBack = keyof typeof SEND_BACK;

/** "Mon 14 Dec, 2:30 PM" in Dubai. */
export const dubaiTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Dubai", weekday: "short", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

/** The role, made once (its pages: My MT5 calls only; scope "closed" keeps every other list empty and every write off,
 *  as for the Sales role — functions/index.ts lets it call the MT5 call functions besides). Left alone if it is there. */
export async function ensureMt5DeskRole(): Promise<void> {
  const now = new Date().toISOString();
  try {
    await col("commission_roles").updateOne(
      { role_key: MT5_DESK_ROLE },
      { $setOnInsert: { role_key: MT5_DESK_ROLE, name: "MT5 Desk", page_permissions: ["Mt5Calls"], data_scope: "closed", active: true, created_date: now, updated_date: now } },
      { upsert: true },
    );
    await col(CALLS).createIndex({ student_id: 1, status: 1 });
    await col(CALLS).createIndex({ desk_id: 1, call_at: 1 });
  } catch (err) {
    console.error("[mt5 desk] could not make the role", err instanceof Error ? err.message : err);
  }
}

/** Whose students' MT5 calls this person books and sees: everyone's (admins → null), their location's (CS Manager),
 *  their team's (Chief Mentor), else their own. The MT5 Desk books none ([]). */
export async function bookingReach(user: AuthUser): Promise<string[] | null> {
  if (isMt5Desk(user)) return [];
  if (isAdminRole(user.app_role)) return null;
  const mgr = await csManagerReach(user);
  if (mgr) return [user.id, ...mgr.ids];
  if (user.app_role === "chief_mentor") return getDownlineIds(user.id);
  return [user.id];
}
const inReach = (reach: string[] | null, csId: string) => reach === null || reach.includes(csId);

const nameOf = (u: any) => String(u?.full_name ?? "").trim() || String(u?.email ?? "");
/** A phone as text: some students' phones are kept as numbers (an import), which the page took as text and crashed on (2026-12-26). */
const phoneText = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const studentName = (s: any) => String(s?.full_name ?? "").trim() || s?.student_code || "A student";

/** The people on the MT5 Desk, to book. */
export async function deskPeople(): Promise<{ id: string; name: string }[]> {
  const rows = (await col("users").find({ app_role: { $in: DESK_ROLES }, status: { $ne: "inactive" } }, { projection: { full_name: 1, email: 1 } }).toArray()) as any[];
  return rows.map((u) => ({ id: String(u._id), name: nameOf(u) })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The round the MT5 Desk takes calls in (the user, 2026-12-18): the counters record keeping whose turn was last. */
export const DESK_TURN = "mt5_desk_turn";
/** Booking with this (or with nobody picked) gives the call to the next person on the MT5 Desk in turn. */
export const AUTO_DESK = "auto";

/**
 * Whose turn it is on the MT5 Desk: everyone on it who isn't switched off, in the order their accounts were made, one
 * call each, then round again — as new students go round the teams (students/intake.ts takeNext). Somebody switched
 * off is skipped; somebody new joins the round. Null when nobody is on the desk.
 */
export async function nextDeskPerson(): Promise<{ _id: unknown; full_name?: string; email?: string } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const rows = (await col("users").find({ app_role: { $in: DESK_ROLES }, status: { $ne: "inactive" } }, { projection: { full_name: 1, email: 1, created_date: 1 } }).toArray()) as any[];
    if (!rows.length) return null;
    const inTurn = rows.map((u) => ({ ...u, key: `${u.created_date ?? ""}|${String(u._id)}` })).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const next = await takeNext(DESK_TURN, inTurn, (u) => ({ last_desk_id: String(u._id), last_desk_name: nameOf(u) }));
    if (next) return next;
  }
  throw new Mt5CallError("The MT5 Desk's turn could not be taken — try again", 503);
}

const rowOf = (c: any) => ({
  id: String(c._id), student_id: c.student_id, student_name: c.student_name, student_code: c.student_code, phone: phoneText(c.phone),
  cs_id: c.cs_id, cs_name: c.cs_name, desk_id: c.desk_id, desk_name: c.desk_name, call_at: c.call_at, status: c.status as Mt5CallStatus,
  note: c.note ?? "", booked_by_name: c.booked_by_name ?? "", reason: c.reason ?? null, outcome_note: c.outcome_note ?? "",
  mt5_login: c.mt5_login ?? "", mt5_server: c.mt5_server ?? "", mt5_email: c.mt5_email ?? "", done_at: c.done_at ?? null,
  done_by_name: c.done_by_name ?? "", created_date: c.created_date,
  edited_at: c.edited_at ?? null, edited_by_name: c.edited_by_name ?? "",
});
export type Mt5CallRow = ReturnType<typeof rowOf>;

/**
 * Onboarded students with no MT5 account yet — the CS's "Needs MT5" list — newest onboarded first, each with their
 * latest MT5 call (booked, or sent back and why). `days`: onboarded in the last N days, or every one (0).
 */
export async function needsMt5(user: AuthUser, days: number): Promise<{ students: any[] }> {
  const reach = await bookingReach(user);
  if (reach && !reach.length) return { students: [] };
  const match: Record<string, unknown> = { onboarded: true, status: { $ne: "INACTIVE" }, ...IS_STUDENT };
  if (reach) match.primary_mentor_id = { $in: reach };
  if (days > 0) match.onboarded_at = { $gte: new Date(Date.now() - days * 86_400_000).toISOString() };
  const students = (await col("students")
    .find(match, { projection: { full_name: 1, student_code: 1, phone: 1, primary_mentor_id: 1, primary_mentor_name: 1, onboarded_at: 1 } })
    .sort({ onboarded_at: -1 }).limit(2000).toArray()) as any[];
  if (!students.length) return { students: [] };
  const ids = students.map((s) => String(s._id));
  const has = new Set(((await col("mt5_accounts").find({ student_id: { $in: ids } }, { projection: { student_id: 1 } }).toArray()) as any[]).map((a) => String(a.student_id)));
  const open = students.filter((s) => !has.has(String(s._id)));
  const calls = (await col(CALLS).find({ student_id: { $in: open.map((s) => String(s._id)) }, status: { $in: ["booked", "sent_back"] } }).sort({ created_date: -1 }).toArray()) as any[];
  const latest = new Map<string, any>();
  for (const c of calls) if (!latest.has(c.student_id)) latest.set(c.student_id, c);
  return {
    students: open.map((s) => ({
      id: String(s._id), full_name: studentName(s), student_code: s.student_code ?? "", phone: phoneText(s.phone),
      cs_id: String(s.primary_mentor_id ?? ""), cs_name: s.primary_mentor_name ?? "", onboarded_at: s.onboarded_at ?? null,
      call: latest.has(String(s._id)) ? rowOf(latest.get(String(s._id))) : null,
    })),
  };
}

/** A student's MT5 calls, newest first — for their page (anyone who may open the student; the desk only theirs). */
export async function callsOfStudent(user: AuthUser, studentId: string): Promise<Mt5CallRow[]> {
  const q: Record<string, unknown> = { student_id: studentId, status: { $ne: "replaced" } };
  if (isMt5Desk(user)) q.desk_id = user.id;
  else {
    const reach = await bookingReach(user);
    if (reach) q.cs_id = { $in: reach };
  }
  return ((await col(CALLS).find(q).sort({ created_date: -1 }).limit(20).toArray()) as any[]).map(rowOf);
}

export class Mt5CallError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Book (or book again) a student's MT5 call. The open one, if any, is replaced. */
export async function bookMt5Call(user: AuthUser, b: { studentId: string; at: string; deskId: string; note?: string }, opts: { quiet?: boolean } = {}): Promise<Mt5CallRow> {
  const reach = await bookingReach(user);
  if (reach && !reach.length) throw new Mt5CallError("The MT5 Desk doesn't book calls — the student's CS does", 403);
  const oid = toObjectId(b.studentId);
  const s: any = oid ? await col("students").findOne({ _id: oid }, { projection: { full_name: 1, student_code: 1, phone: 1, primary_mentor_id: 1, primary_mentor_name: 1, not_student: 1 } }) : null;
  if (!s || s.not_student === true) throw new Mt5CallError("Student not found", 404);
  const csId = String(s.primary_mentor_id ?? "");
  if (!inReach(reach, csId)) throw new Mt5CallError("Only this student's CS (or their manager) books their MT5 call", 403);
  const at = Date.parse(b.at);
  if (!Number.isFinite(at)) throw new Mt5CallError("Pick when to call");
  if (at < Date.now() - PAST_GRACE_MS) throw new Mt5CallError("That time has passed — pick a time from now");
  if (at > Date.now() + 90 * 86_400_000) throw new Mt5CallError("Pick a time within the next 90 days");
  // Nobody picked, or Auto: the next person on the desk in turn (2026-12-18). Somebody picked: them.
  const auto = !b.deskId || b.deskId === AUTO_DESK;
  const deskOid = auto ? null : toObjectId(b.deskId);
  const desk: any = auto ? await nextDeskPerson()
    : deskOid ? await col("users").findOne({ _id: deskOid, app_role: { $in: DESK_ROLES }, status: { $ne: "inactive" } }, { projection: { full_name: 1, email: 1 } }) : null;
  if (!desk) throw new Mt5CallError(auto ? "Nobody is on the MT5 Desk yet" : "Pick someone on the MT5 Desk");
  const csUser: any = csId ? await col("users").findOne({ _id: toObjectId(csId) as any }, { projection: { full_name: 1, email: 1 } }) : null;

  const now = new Date().toISOString();
  const sid = String(s._id);
  await col(CALLS).updateMany({ student_id: sid, status: { $in: ["booked", "sent_back"] } }, { $set: { status: "replaced", updated_date: now } });
  const doc = {
    student_id: sid, student_name: studentName(s), student_code: s.student_code ?? "", phone: phoneText(s.phone),
    cs_id: csId, cs_name: csUser ? nameOf(csUser) : String(s.primary_mentor_name ?? ""),
    desk_id: String(desk._id), desk_name: nameOf(desk), call_at: new Date(at).toISOString(), status: "booked" as Mt5CallStatus,
    note: String(b.note ?? "").trim().slice(0, 500), booked_by_id: user.id, booked_by_name: nameOf(user),
    reminder: {}, created_date: now, updated_date: now,
  };
  const r = await col(CALLS).insertOne(doc as any);
  // Booked many at once (bookNeedsCallTimetable): one message for the lot instead.
  if (!opts.quiet) await notify([doc.desk_id], {
    type: "mt5_call_booked", title: `MT5 call booked: ${doc.student_name}`,
    body: `${dubaiTime(doc.call_at)} (Dubai) · booked by ${doc.booked_by_name}${doc.note ? ` · ${doc.note}` : ""}`.slice(0, 300),
    link: "/Mt5Calls",
  }).catch(() => {});
  return rowOf({ ...doc, _id: r.insertedId });
}

/** The calls this person sees: the desk their own; the CS side theirs (by reach); `tab` today / upcoming / done. */
export async function listMt5Calls(user: AuthUser, tab: string, deskId?: string): Promise<{ calls: Mt5CallRow[]; counts: Record<string, number> }> {
  const base: Record<string, unknown> = {};
  if (isMt5Desk(user)) base.desk_id = user.id;
  else {
    const reach = await bookingReach(user);
    if (reach) base.cs_id = { $in: reach };
    if (deskId) base.desk_id = deskId;
  }
  const dayStart = new Date(new Date().toLocaleString("sv-SE", { timeZone: "Asia/Dubai" }).slice(0, 10) + "T00:00:00+04:00");
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const today = { ...base, status: "booked", call_at: { $lt: dayEnd.toISOString() } }; // today's, and any still open from before (overdue)
  const upcoming = { ...base, status: "booked", call_at: { $gte: dayEnd.toISOString() } };
  const done = { ...base, status: { $in: ["collected", "sent_back"] }, done_at: { $gte: new Date(Date.now() - 30 * 86_400_000).toISOString() } };
  const q = tab === "upcoming" ? upcoming : tab === "done" ? done : today;
  const [calls, nToday, nUp, nCollected, nBack] = await Promise.all([
    col(CALLS).find(q).sort(tab === "done" ? { done_at: -1 } : { call_at: 1 }).limit(500).toArray(),
    col(CALLS).countDocuments(today),
    col(CALLS).countDocuments(upcoming),
    col(CALLS).countDocuments({ ...base, status: "collected", done_at: { $gte: dayStart.toISOString() } }),
    col(CALLS).countDocuments({ ...base, status: "sent_back", done_at: { $gte: dayStart.toISOString() } }),
  ]);
  const overdue = await col(CALLS).countDocuments({ ...base, status: "booked", call_at: { $lt: new Date().toISOString() } });
  return { calls: (calls as any[]).map(rowOf), counts: { today: nToday, upcoming: nUp, collected_today: nCollected, sent_back_today: nBack, overdue } };
}

/** How the call went — the desk person it is booked with (or an admin). */
export async function saveMt5Outcome(
  user: AuthUser,
  b: { callId: string; outcome: string; login?: string; server?: string; email?: string; note?: string },
): Promise<{ call: Mt5CallRow; kept?: string }> {
  const oid = toObjectId(b.callId);
  const c: any = oid ? await col(CALLS).findOne({ _id: oid }) : null;
  if (!c) throw new Mt5CallError("Call not found", 404);
  if (!(isAdminRole(user.app_role) || (isMt5Desk(user) && c.desk_id === user.id))) throw new Mt5CallError("This call is booked with someone else on the MT5 Desk", 403);
  if (c.status !== "booked") throw new Mt5CallError("This call is already done — the CS can book another", 409);
  const note = String(b.note ?? "").trim().slice(0, 500);
  const now = new Date().toISOString();
  const by = { email: user.email, name: nameOf(user) };

  if (b.outcome === "collected") {
    const login = mt5LoginOf(b.login);
    if (!MT5_LOGIN.test(login)) throw new Mt5CallError("The MT5 login is its number: 4 to 15 digits");
    const server = String(b.server ?? "").trim().slice(0, 80);
    if (!server) throw new Mt5CallError("Which MT5 server is it on?");
    const email = String(b.email ?? "").trim().toLowerCase().slice(0, 200);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Mt5CallError("That MT5 email doesn't look right");
    const s: any = await col("students").findOne({ _id: toObjectId(c.student_id) as any }, { projection: { full_name: 1, student_code: 1, mt5_email: 1, email: 1 } });
    if (!s) throw new Mt5CallError("Student not found", 404);
    const kept = await keepMt5(s, login, by, "mt5_desk");
    if (kept === "taken") throw new Mt5CallError("That MT5 login is already another student's", 409);
    await col("mt5_accounts").updateOne({ student_id: c.student_id, mt5_login: login }, { $set: { server, ...(email ? { mt5_email: email } : {}), updated_date: now } });
    // Their MT5 email for funding requests, when they have none yet — never over one, never their LMS email again.
    if (email && !s.mt5_email && email !== String(s.email ?? "").toLowerCase()) await col("students").updateOne({ _id: s._id }, { $set: { mt5_email: email, updated_date: now } });
    // Claimed on the call: two clicks keep it once.
    const r = await col(CALLS).findOneAndUpdate({ _id: oid as any, status: "booked" }, { $set: {
      status: "collected", mt5_login: login, mt5_server: server, mt5_email: email, outcome_note: note, done_at: now, done_by_id: user.id, done_by_name: by.name, updated_date: now,
    } }, { returnDocument: "after" });
    if (!r) throw new Mt5CallError("This call is already done", 409);
    // 2 AED for the desk person who got it (./mt5DeskCommission.ts, 2026-12-26).
    await creditMt5Collected(r as any, { id: user.id, name: by.name, onDesk: isMt5Desk(user) });
    if (c.cs_id) await notify([c.cs_id], {
      type: "mt5_call_collected", title: `MT5 account in: ${c.student_name}`,
      body: `MT5 ${login} · ${server} — from ${by.name} on the MT5 Desk`.slice(0, 300), link: `/StudentDetail?id=${c.student_id}`,
    }).catch(() => {});
    return { call: rowOf(r), kept };
  }

  if (!(b.outcome in SEND_BACK)) throw new Mt5CallError("How did the call go?");
  const reason = b.outcome as SendBack;
  const r = await col(CALLS).findOneAndUpdate({ _id: oid as any, status: "booked" }, { $set: {
    status: "sent_back", reason, outcome_note: note, done_at: now, done_by_id: user.id, done_by_name: by.name, updated_date: now,
  } }, { returnDocument: "after" });
  if (!r) throw new Mt5CallError("This call is already done", 409);
  if (c.cs_id) await notify([c.cs_id], {
    type: "mt5_call_sent_back", title: `Book the MT5 call again: ${c.student_name}`,
    body: `${SEND_BACK[reason]}${note ? ` · ${note}` : ""} — ${by.name}, MT5 Desk`.slice(0, 300), link: "/Mt5Calls",
  }).catch(() => {});
  return { call: rowOf(r) };
}

/**
 * Correct what was entered for a collected call (the user, 2026-12-18): its MT5 login, server, MT5 email or note — by
 * the desk person it was with (or who did it), or an admin. A new login moves the student's MT5 account kept from this
 * call to it (never to another student's login) and their funding requests still pending that carry the old one; the
 * CS who booked it is told what changed, before and after. Each change is kept on the call (`edits`).
 */
export async function editMt5Outcome(
  user: AuthUser,
  b: { callId: string; login?: string; server?: string; email?: string; note?: string },
): Promise<{ call: Mt5CallRow; changed: string[] }> {
  const oid = toObjectId(b.callId);
  const c: any = oid ? await col(CALLS).findOne({ _id: oid }) : null;
  if (!c) throw new Mt5CallError("Call not found", 404);
  const mine = isMt5Desk(user) && (c.desk_id === user.id || c.done_by_id === user.id);
  if (!(isAdminRole(user.app_role) || mine)) throw new Mt5CallError("Only the MT5 Desk person on this call (or an admin) can change it", 403);
  if (c.status !== "collected") throw new Mt5CallError("Only a call with the MT5 account in can be changed here", 409);

  const login = b.login === undefined ? c.mt5_login : mt5LoginOf(b.login);
  if (!MT5_LOGIN.test(login)) throw new Mt5CallError("The MT5 login is its number: 4 to 15 digits");
  const server = b.server === undefined ? c.mt5_server : String(b.server).trim().slice(0, 80);
  if (!server) throw new Mt5CallError("Which MT5 server is it on?");
  const email = b.email === undefined ? (c.mt5_email ?? "") : String(b.email).trim().toLowerCase().slice(0, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Mt5CallError("That MT5 email doesn't look right");
  const note = b.note === undefined ? (c.outcome_note ?? "") : String(b.note).trim().slice(0, 500);

  const before = { mt5_login: c.mt5_login ?? "", mt5_server: c.mt5_server ?? "", mt5_email: c.mt5_email ?? "", outcome_note: c.outcome_note ?? "" };
  const after = { mt5_login: login, mt5_server: server, mt5_email: email, outcome_note: note };
  const LABEL: Record<string, string> = { mt5_login: "MT5 login", mt5_server: "server", mt5_email: "MT5 email", outcome_note: "note" };
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => before[k] !== after[k]);
  if (!changed.length) return { call: rowOf(c), changed: [] };

  const now = new Date().toISOString();
  const by = nameOf(user);
  if (before.mt5_login !== login) {
    const owner = await col("mt5_accounts").findOne({ mt5_login: login }, { projection: { student_id: 1 } }) as any;
    if (owner && String(owner.student_id) !== c.student_id) throw new Mt5CallError("That MT5 login is already another student's", 409);
    if (!owner) {
      // The account this call kept, now under the right number; none to move (kept elsewhere): the new one is kept.
      const moved = await col("mt5_accounts").updateOne({ student_id: c.student_id, mt5_login: before.mt5_login },
        { $set: { mt5_login: login, server, ...(email ? { mt5_email: email } : {}), updated_date: now, corrected_by_name: by } });
      if (!moved.matchedCount) {
        const s: any = await col("students").findOne({ _id: toObjectId(c.student_id) as any }, { projection: { full_name: 1, student_code: 1 } });
        if (s) await keepMt5(s, login, { email: user.email, name: by }, "mt5_desk");
      }
    }
    await col("funding_transactions").updateMany({ student_id: c.student_id, status: "PENDING", mt5_login: before.mt5_login }, { $set: { mt5_login: login, updated_date: now } });
  } else {
    await col("mt5_accounts").updateOne({ student_id: c.student_id, mt5_login: login }, { $set: { server, ...(email ? { mt5_email: email } : {}), updated_date: now } });
  }

  const r = await col(CALLS).findOneAndUpdate({ _id: oid as any, status: "collected" }, {
    $set: { ...after, updated_date: now, edited_at: now, edited_by_id: user.id, edited_by_name: by },
    $push: { edits: { at: now, by_id: user.id, by_name: by, before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])) } },
  } as any, { returnDocument: "after" });
  if (!r) throw new Mt5CallError("This call was changed meanwhile — refresh and try again", 409);

  const what = changed.map((k) => `${LABEL[k]} ${before[k] || "—"} → ${after[k] || "—"}`).join(" · ");
  const tell = [...new Set([c.cs_id, c.booked_by_id].filter((id) => id && id !== user.id))];
  if (tell.length) await notify(tell, {
    type: "mt5_call_edited", title: `MT5 details changed: ${c.student_name}`,
    body: `${what} — ${by}, MT5 Desk`.slice(0, 300), link: `/StudentDetail?id=${c.student_id}`,
  }).catch(() => {});
  return { call: rowOf(r), changed: changed.map((k) => LABEL[k]!) };
}

/** One look: booked calls due a reminder — 15 minutes before and at the time, each once per time. */
export async function mt5CallReminderTick(now = Date.now()): Promise<number> {
  const due = (await col(CALLS).find({
    status: "booked",
    call_at: { $gte: new Date(now - LATE_MS).toISOString(), $lte: new Date(now + SOON_MS).toISOString() },
  }).toArray()) as any[];
  let sent = 0;
  for (const c of due) {
    const at = Date.parse(c.call_at);
    const which = now >= at ? "now" : "soon";
    const r = await col(CALLS).updateOne({ _id: c._id, [`reminder.${which}`]: { $ne: c.call_at } }, { $set: { [`reminder.${which}`]: c.call_at } });
    if (r.modifiedCount !== 1) continue;
    await notify([c.desk_id], {
      type: "mt5_call_due",
      title: which === "soon" ? `MT5 call in ${Math.max(1, Math.round((at - now) / MINUTE))} min: ${c.student_name}` : `MT5 call now: ${c.student_name}`,
      body: `${c.phone || "No phone on file"} · CS ${c.cs_name || "—"}${c.note ? ` · ${c.note}` : ""}`.slice(0, 300),
      link: "/Mt5Calls", tag: `mt5-call-${String(c._id)}`, renotify: true,
    }).catch(() => {});
    sent++;
  }
  return sent;
}

/** Every minute (MT5_CALL_REMINDERS=off keeps a server out of it, as FOLLOWUP_REMINDERS does). */
export function startMt5CallReminderWorker(): void {
  if (/^(off|false|0|no)$/i.test(process.env.MT5_CALL_REMINDERS ?? "")) return;
  setInterval(() => void mt5CallReminderTick().catch((err) => console.error("[mt5-calls] reminders failed", err)), MINUTE);
}
