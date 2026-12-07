import { col } from "../db";
import { toObjectId } from "../lib/id";

/* ────────────────────────────────────────────────────────────────────────────
   When a student was last touched (the user, 2026-12-07: "students not touched — no call, no message, nothing after
   they get the latest CS").

   `last_touched_at` on the student: the latest of a call with them (3CX, either way, answered or not), a WhatsApp
   message sent to them, a follow-up logged or updated, or an action on them by a person (onboarded, priority, tag,
   LMS ticket or access, course upgrade, payment link, details). The Students page compares it with `assigned_at` —
   nothing since their CS got them is "untouched". Only ever moved forward ($max), so a late or repeated event never
   takes it back. scripts/last-touched-backfill.ts fills it in for what happened before it was kept.

   Never throws: what was done matters more than the note that it was.
──────────────────────────────────────────────────────────────────────────── */

/** History lines that are a person doing something with the student (students/history.ts). */
export const TOUCH_HISTORY_TYPES = new Set([
  "onboarding_changed", "priority_changed", "tag_changed", "lms_ticket", "lms_access", "lms_enrolment",
  "course_upgrade", "payment_link", "details_changed", "level_changed",
]);

/** Marks each student touched at `at` (an ISO time), or later if they already were. */
export async function touchStudents(touches: { id: unknown; at?: string }[]): Promise<void> {
  try {
    const latest = new Map<string, string>();
    for (const t of touches) {
      const id = String(t.id ?? "");
      if (!id) continue;
      const at = t.at && !Number.isNaN(Date.parse(t.at)) ? new Date(t.at).toISOString() : new Date().toISOString();
      if ((latest.get(id) ?? "") < at) latest.set(id, at);
    }
    if (!latest.size) return;
    const ops = [...latest.entries()].flatMap(([id, at]) => {
      const oid = toObjectId(id);
      return oid ? [{ updateOne: { filter: { _id: oid }, update: { $max: { last_touched_at: at } } } }] : [];
    });
    if (ops.length) await col("students").bulkWrite(ops as any, { ordered: false });
  } catch (err) {
    console.error("[student touch] could not record", err);
  }
}
