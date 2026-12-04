import type { AuthUser } from "../auth/middleware";
import { col } from "../db";
import { toObjectId } from "../lib/id";
import { meetingRows, type MeetingPayment } from "./meetingOutcomes";

/*
 * Root's meetings report (the user, 2026-12-04: "the meeting done by and meeting closed or not, from the CS Portal and
 * the sales CRM portals also, month wise"): this portal's half, behind Root's secret (portal/service.ts).
 *
 *   • rows — every CS Portal student meeting in those days (the LMS's askOutcome meetings), one row per student of ours
 *     on it, exactly as Meetings done works them out for an admin: the mentor, the outcome, the course payment that
 *     came from it and Converted (functions/meetingOutcomes.ts: an approved course payment linked to the meeting, or
 *     not linked and naming the meeting's mentor as "Meeting Conducted By" after it).
 *   • unbooked — course payments raised in those days that name a "Meeting Conducted By" mentor but no meeting — not
 *     linked to one, and not any row's payment: a close with no meeting on the Mentor Calendar (as the backfilled ones
 *     of 2026-11-10 are).
 *
 * Read only. Client names are in it: Root only.
 */

/** Reads as a Super Admin sees Meetings done: everyone's meetings, none "held" by the reader. */
const ROOT_READER: AuthUser = { id: "root-service", email: "", full_name: "Root", app_role: "super_admin" };

const DAY_MS = 86_400_000;
const emailOf = (v: unknown) => String(v ?? "").trim().toLowerCase();

export interface ClosedMeetingStudent { id: string; code: string; name: string; cs: string; team: string }
export interface ClosedMeetingRow {
  meeting_id: string; starts_at: string; status: string; title: string; category: string;
  mentor: { name: string; email: string }; booked_by: string; attendee: string;
  student: ClosedMeetingStudent | null; stage: string; summary: string;
  converted: boolean; payment: MeetingPayment | null;
}
export interface UnbookedPayment {
  id: string; date: string; product: string; aed: number; status: "approved" | "pending";
  mentor: { id: string; name: string; email: string }; student: ClosedMeetingStudent; requested_by: string;
}

/** `from`/`to`: Dubai days, `to` included. The caller checks them (≤ 400 days, from ≤ to). */
export async function meetingsClosedForPortal(from: string, to: string): Promise<{
  from: string; to: string; rows: ClosedMeetingRow[]; unbooked: UnbookedPayment[];
  counts: { meetings: number; converted: number; unbooked: number };
}> {
  const all = await meetingRows(ROOT_READER, from, to);
  const rows: ClosedMeetingRow[] = all.map((r) => ({
    meeting_id: r.meeting_id, starts_at: r.starts_at, status: r.status, title: r.title, category: r.category,
    mentor: { name: r.mentor?.name ?? "", email: emailOf(r.mentor?.email) }, booked_by: emailOf(r.booked_by), attendee: r.attendee,
    student: r.student ? { id: r.student.id, code: r.student.code, name: r.student.name, cs: r.student.cs, team: r.student.team } : null,
    stage: r.stage, summary: r.summary, converted: r.converted, payment: r.payment,
  }));

  const used = new Set(rows.map((r) => r.payment?.id).filter(Boolean) as string[]);
  const start = new Date(`${from}T00:00:00+04:00`).toISOString();
  const end = new Date(Date.parse(`${to}T00:00:00+04:00`) + DAY_MS).toISOString();
  const txs = (await col("funding_transactions").find(
    {
      type: "BONUS", "course_payment.product": { $exists: true }, status: { $in: ["APPROVED", "PENDING"] },
      bonus_credit: { $in: [null, ""] }, requested_at: { $gte: start, $lt: end },
      meeting_mentor_name: { $nin: [null, ""] }, meeting_mentor_none: { $ne: true },
      // Linked to a meeting (even one outside these days): that meeting's, not "no meeting".
      "meeting_link.meeting_id": { $in: [null, ""] },
    },
    { projection: { student_id: 1, status: 1, requested_at: 1, approved_at: 1, amount_aed: 1, course_payment: 1, meeting_mentor_id: 1, meeting_mentor_name: 1, requested_by_name: 1 } },
  ).sort({ requested_at: 1 }).toArray()) as any[];
  const open = txs.filter((t) => !used.has(String(t._id)));

  const sids = [...new Set(open.map((t) => String(t.student_id ?? "")).filter(Boolean))];
  const students = sids.length
    ? ((await col("students").find({ _id: { $in: sids.map(asId) } } as any, { projection: { full_name: 1, student_code: 1, primary_mentor_name: 1, team_name: 1 } }).toArray()) as any[])
    : [];
  const studentOf = new Map(students.map((s) => [String(s._id), s]));
  const mids = [...new Set(open.map((t) => String(t.meeting_mentor_id ?? "")).filter(Boolean))];
  const mentors = mids.length ? ((await col("users").find({ _id: { $in: mids.map(asId) } } as any, { projection: { email: 1 } }).toArray()) as any[]) : [];
  const mentorEmail = new Map(mentors.map((u) => [String(u._id), emailOf(u.email)]));

  const unbooked: UnbookedPayment[] = open.map((t) => {
    const s = studentOf.get(String(t.student_id ?? ""));
    return {
      id: String(t._id), date: String(t.requested_at ?? ""), product: String(t.course_payment?.product ?? ""),
      aed: Number(t.course_payment?.paid_today_aed) || Number(t.amount_aed) || 0, status: t.status === "APPROVED" ? "approved" : "pending",
      mentor: { id: String(t.meeting_mentor_id ?? ""), name: String(t.meeting_mentor_name ?? ""), email: mentorEmail.get(String(t.meeting_mentor_id ?? "")) ?? "" },
      student: { id: String(t.student_id ?? ""), code: String(s?.student_code ?? ""), name: String(s?.full_name ?? "").trim(), cs: String(s?.primary_mentor_name ?? ""), team: String(s?.team_name ?? "") },
      requested_by: String(t.requested_by_name ?? ""),
    };
  });

  return {
    from, to, rows, unbooked,
    counts: { meetings: new Set(rows.map((r) => r.meeting_id)).size, converted: new Set(rows.filter((r) => r.converted).map((r) => r.meeting_id)).size, unbooked: unbooked.length },
  };
}

/** Students' and users' ids are ObjectIds here; one that isn't is looked up as written. */
const asId = (id: string): unknown => toObjectId(id) ?? id;
