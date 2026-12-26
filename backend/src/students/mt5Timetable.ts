import { col } from "../db";
import type { AuthUser } from "../auth/middleware";
import { isAdminRole } from "../lib/roles";
import { notify } from "../lib/notify";
import { IS_STUDENT } from "./notStudent";
import { bonusPendingOf, idsWithBonusPending } from "./bonusPending";
import { bookMt5Call, bookingReach, deskPeople, dubaiTime, Mt5CallError } from "./mt5Calls";

/* ─────────────────────────────────────────────────────────────────�
   The Needs-a-call students booked with the MT5 Desk in one go (the user,
   2026-12-25: "this needs call need to go to MT5 desk people … those two
   people book for tomorrow and a time table … no need collapse").

   The students whose sales-close bonus waits for a call (bonus pending,
   Needs a call) and who have no MT5 call booked, the longest waiting first,
   are laid out on a day's timetable (Dubai time): a slot every N minutes
   from the start, a break left free, none after the end. Each slot gives
   every person on the MT5 Desk one call, in turn, and a slot a person has a
   call booked in already is theirs no more — nobody gets two calls at once.
   A student who doesn't fit is said, not dropped quietly.

   The plan is shown first; booking books each as a normal MT5 call (the
   same rules, the open one replaced), one message per desk person with
   their calls. Admins and CS Managers (their CSs' students).
───────────────────────────────────────────────────────────────── */

const CALLS = "mt5_calls";
const DUBAI_OFFSET_MS = 4 * 3_600_000;
const MINUTE = 60_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface TimetableAsk { day: string; start: string; end: string; minutes: number; breakFrom?: string; breakTo?: string;
  /** Only students with no MT5 account yet (scripts/book-needs-call-timetable.ts, 2026-12-25). */
  withoutMt5?: boolean }
export interface Slot { student_id: string; student_name: string; student_code: string; cs_name: string; waiting_days: number; at: string; desk_id: string; desk_name: string }
export interface Timetable { day: string; slots: Slot[]; left: { student_id: string; student_name: string; student_code: string; cs_name: string }[]; already_booked: number; have_mt5?: number; desk: { id: string; name: string; calls: number }[] }

/** "2026-12-26" + "10:30" in Dubai, as an instant (ms). */
const dubaiAt = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00.000Z`) - DUBAI_OFFSET_MS;

export function checkAsk(a: TimetableAsk): string | null {
  if (!DAY.test(a.day) || !Number.isFinite(Date.parse(`${a.day}T00:00:00Z`))) return "Pick the day";
  if (!TIME.test(a.start) || !TIME.test(a.end)) return "Give the start and end times";
  if (a.end <= a.start) return "The end must be after the start";
  if (!Number.isInteger(a.minutes) || a.minutes < 5 || a.minutes > 120) return "Minutes per call: 5 to 120";
  if (a.breakFrom || a.breakTo) {
    if (!TIME.test(a.breakFrom ?? "") || !TIME.test(a.breakTo ?? "") || (a.breakTo ?? "") <= (a.breakFrom ?? "")) return "Give the break's start and end, or neither";
  }
  return null;
}

/** Only admins and CS Managers book a timetable. */
async function mayBookMany(user: AuthUser): Promise<string[] | null> {
  if (!(isAdminRole(user.app_role) || user.app_role === "cs_manager")) throw new Mt5CallError("Only admins and CS Managers book the Needs-a-call students in one go", 403);
  return bookingReach(user);
}

/** The day's timetable: who, when, with whom — nothing booked. */
export async function planNeedsCallTimetable(user: AuthUser, a: TimetableAsk, now = Date.now()): Promise<Timetable> {
  const bad = checkAsk(a);
  if (bad) throw new Mt5CallError(bad);
  const reach = await mayBookMany(user);
  const desk = await deskPeople();
  if (!desk.length) throw new Mt5CallError("Nobody is on the MT5 Desk yet");

  // The Needs-a-call students in reach, the longest waiting first.
  const ids = await idsWithBonusPending("needs_call");
  const { toObjectId } = await import("../lib/id");
  const match: Record<string, unknown> = { _id: { $in: ids.map((id) => toObjectId(id)).filter(Boolean) as any[] }, status: { $ne: "INACTIVE" }, ...IS_STUDENT };
  if (reach) match.primary_mentor_id = { $in: reach };
  const students = (await col("students").find(match, { projection: { full_name: 1, student_code: 1, primary_mentor_name: 1 } }).toArray()) as any[];
  const open = new Set(((await col(CALLS).find({ student_id: { $in: students.map((s) => String(s._id)) }, status: "booked" }, { projection: { student_id: 1 } }).toArray()) as any[]).map((c) => String(c.student_id)));
  // Only those with no MT5 account yet, when asked: the others are left out as if booked (counted apart).
  let hasMt5 = new Set<string>();
  if (a.withoutMt5) {
    hasMt5 = new Set(((await col("mt5_accounts").find({ student_id: { $in: students.map((s) => String(s._id)) } }, { projection: { student_id: 1 } }).toArray()) as any[]).map((x) => String(x.student_id)));
    for (const s of students) if (hasMt5.has(String(s._id)) && !open.has(String(s._id))) open.add(`mt5:${String(s._id)}`);
  }
  const skip = (id: string) => open.has(id) || hasMt5.has(id);
  const pending = await bonusPendingOf(students.filter((s) => !skip(String(s._id))).map((s) => String(s._id)));
  const queue = students
    .filter((s) => !skip(String(s._id)))
    .map((s) => ({ s, since: pending.get(String(s._id))?.since || "" }))
    .sort((x, y) => (x.since || "~").localeCompare(y.since || "~") || String(x.s.full_name ?? "").localeCompare(String(y.s.full_name ?? "")));

  // What each desk person has booked that day already: those slots are not theirs to give.
  const dayStart = dubaiAt(a.day, "00:00");
  const taken = new Map<string, number[]>();
  for (const c of (await col(CALLS).find({ status: "booked", desk_id: { $in: desk.map((d) => d.id) }, call_at: { $gte: new Date(dayStart).toISOString(), $lt: new Date(dayStart + 86_400_000).toISOString() } }, { projection: { desk_id: 1, call_at: 1 } }).toArray()) as any[]) {
    taken.set(String(c.desk_id), [...(taken.get(String(c.desk_id)) ?? []), Date.parse(c.call_at)]);
  }
  const len = a.minutes * MINUTE;
  const busy = (deskId: string, at: number) => (taken.get(deskId) ?? []).some((t) => t > at - len && t < at + len);

  const slots: Slot[] = [];
  const startAt = dubaiAt(a.day, a.start), endAt = dubaiAt(a.day, a.end);
  const breakFrom = a.breakFrom ? dubaiAt(a.day, a.breakFrom) : null, breakTo = a.breakTo ? dubaiAt(a.day, a.breakTo) : null;
  let next = 0;
  for (let at = startAt; at + len <= endAt && next < queue.length; at += len) {
    if (at < now) continue;                                                      // a time gone today
    if (breakFrom !== null && breakTo !== null && at < breakTo && at + len > breakFrom) continue;
    for (const d of desk) {
      if (next >= queue.length) break;
      if (busy(d.id, at)) continue;
      const { s, since } = queue[next++]!;
      slots.push({
        student_id: String(s._id), student_name: String(s.full_name ?? "").trim() || s.student_code || "A student", student_code: s.student_code ?? "",
        cs_name: s.primary_mentor_name ?? "", waiting_days: since ? Math.max(0, Math.floor((now - Date.parse(since)) / 86_400_000)) : 0,
        at: new Date(at).toISOString(), desk_id: d.id, desk_name: d.name,
      });
    }
  }
  return {
    day: a.day, slots,
    left: queue.slice(next).map(({ s }) => ({ student_id: String(s._id), student_name: String(s.full_name ?? "").trim() || s.student_code || "A student", student_code: s.student_code ?? "", cs_name: s.primary_mentor_name ?? "" })),
    already_booked: [...open].filter((id) => !id.startsWith("mt5:")).length,
    ...(a.withoutMt5 ? { have_mt5: [...open].filter((id) => id.startsWith("mt5:")).length } : {}),
    desk: desk.map((d) => ({ ...d, calls: slots.filter((x) => x.desk_id === d.id).length })),
  };
}

/** Books the timetable as it stands now (planned again, so nothing booked meanwhile is booked twice). */
export async function bookNeedsCallTimetable(user: AuthUser, a: TimetableAsk): Promise<{ booked: number; failed: { student_name: string; why: string }[]; left: number }> {
  const plan = await planNeedsCallTimetable(user, a);
  const note = "Needs a call — their sales-close bonus waits for this call";
  let booked = 0;
  const failed: { student_name: string; why: string }[] = [];
  const mine = new Map<string, Slot[]>();
  for (const s of plan.slots) {
    try {
      await bookMt5Call(user, { studentId: s.student_id, at: s.at, deskId: s.desk_id, note }, { quiet: true });
      booked++;
      mine.set(s.desk_id, [...(mine.get(s.desk_id) ?? []), s]);
    } catch (err) {
      failed.push({ student_name: s.student_name, why: err instanceof Error ? err.message : "Not booked" });
    }
  }
  for (const [deskId, list] of mine) {
    await notify([deskId], {
      type: "mt5_call_booked", title: `${list.length} MT5 call${list.length === 1 ? "" : "s"} booked for you`,
      body: `${dubaiTime(list[0]!.at)} to ${dubaiTime(list[list.length - 1]!.at)} (Dubai) · Needs-a-call students · booked by ${String(user.full_name ?? "").trim() || user.email}`.slice(0, 300),
      link: "/Mt5Calls",
    }).catch(() => {});
  }
  return { booked, failed, left: plan.left.length };
}

/* ── A new student, booked by themselves (the user, 2026-12-26: "if new student came to CS Portal from sales portals
   it will auto call book for that day's available slot … if they do not have the MT5") ─────────────────────────
   A student created from finance (a sales CRM close) with no MT5 account gets an MT5 call in the MT5 Desk's first free
   10-minute slot from 15 minutes on, 10:00–19:00 Dubai, Monday to Saturday — the next working day once today is full
   or over. The desk person free first takes it; both free, the desk's turn decides. A normal MT5 call: the desk
   person is told as usual, and so is the CS. Never in the way of the student arriving: a failure is only logged. */

export const AUTO_HOURS = { start: "10:00", end: "19:00", minutes: 10, leadMinutes: 15, daysAhead: 7 };
const SYSTEM = { id: "000000000000000000000000", email: "", full_name: "Automatic MT5 booking", app_role: "super_admin" };

/** The first slot from `from` (ms) a desk person is free in: { at, deskId } — or null within the days ahead. */
export async function firstFreeSlot(from: number, deskIds: string[], pick: (free: string[]) => Promise<string>): Promise<{ at: number; deskId: string } | null> {
  const len = AUTO_HOURS.minutes * MINUTE;
  const startDay = new Date(from + DUBAI_OFFSET_MS).toISOString().slice(0, 10);
  const until = dubaiAt(startDay, "00:00") + (AUTO_HOURS.daysAhead + 1) * 86_400_000;
  const calls = (await col(CALLS).find({ status: "booked", desk_id: { $in: deskIds }, call_at: { $gte: new Date(from - len).toISOString(), $lt: new Date(until).toISOString() } }, { projection: { desk_id: 1, call_at: 1 } }).toArray()) as any[];
  const busy = (deskId: string, at: number) => calls.some((c) => String(c.desk_id) === deskId && Math.abs(Date.parse(c.call_at) - at) < len);
  for (let i = 0; i <= AUTO_HOURS.daysAhead; i++) {
    const day = new Date(dubaiAt(startDay, "00:00") + i * 86_400_000 + DUBAI_OFFSET_MS).toISOString().slice(0, 10);
    if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) continue;               // Sunday off
    const open = dubaiAt(day, AUTO_HOURS.start), close = dubaiAt(day, AUTO_HOURS.end);
    for (let at = open; at + len <= close; at += len) {
      if (at < from) continue;
      const free = deskIds.filter((id) => !busy(id, at));
      if (free.length) return { at, deskId: free.length === 1 ? free[0]! : await pick(free) };
    }
  }
  return null;
}

/** Books a just-arrived student's MT5 call, when they have no MT5 account and no call booked. Returns what it did. */
export async function autoBookMt5(studentId: string, source: string, now = Date.now()): Promise<{ booked?: { at: string; desk: string }; skipped?: string }> {
  try {
    if (await col("mt5_accounts").findOne({ student_id: studentId }, { projection: { _id: 1 } })) return { skipped: "has an MT5 account" };
    if (await col(CALLS).findOne({ student_id: studentId, status: "booked" }, { projection: { _id: 1 } })) return { skipped: "a call is booked already" };
    const desk = await deskPeople();
    if (!desk.length) return { skipped: "nobody on the MT5 Desk" };
    const { nextDeskPerson } = await import("./mt5Calls");
    const pick = async (free: string[]) => { const n = await nextDeskPerson(); return n && free.includes(String(n._id)) ? String(n._id) : free[0]!; };
    const lead = AUTO_HOURS.leadMinutes * MINUTE, len = AUTO_HOURS.minutes * MINUTE;
    const from = Math.ceil((now + lead) / len) * len;                          // on the 10-minute grid
    const slot = await firstFreeSlot(from, desk.map((d) => d.id), pick);
    if (!slot) return { skipped: `no free slot in the next ${AUTO_HOURS.daysAhead} days` };
    const call = await bookMt5Call(SYSTEM, { studentId, at: new Date(slot.at).toISOString(), deskId: slot.deskId, note: `New student from ${source} — booked automatically` });
    if (call.cs_id) {
      await notify([call.cs_id], {
        type: "mt5_call_booked", title: `MT5 call booked: ${call.student_name}`,
        body: `${dubaiTime(call.call_at)} (Dubai) with ${call.desk_name} — booked automatically for your new student`.slice(0, 300),
        link: "/Mt5Calls",
      }).catch(() => {});
    }
    return { booked: { at: call.call_at, desk: call.desk_name } };
  } catch (err) {
    console.error("[mt5 auto-book] could not book", { studentId, err: err instanceof Error ? err.message : err });
    return { skipped: err instanceof Error ? err.message : "could not book" };
  }
}
