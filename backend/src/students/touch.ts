import { col } from "../db";
import { toObjectId } from "../lib/id";

/* ────────────────────────────────────────────────────────────────────────────
   Whether anything has happened with a student since their CS got them (the user, 2026-12-07: "nothing done means
   calls not happened yet, or classes not attended, or any meeting not done — only calls, classes and meetings").

   Four things count, each against `assigned_at`:
     a call     `last_call_at` — the last ANSWERED 3CX call with them, either way (kept here, from students/calls.ts);
     WhatsApp   `last_whatsapp_at` — the last WhatsApp message SENT to them, from here or the phone (2026-12-07: "any
                message sent"; kept here, from whatsapp/service.ts);
     a class    `lms_classes.last_attended_at` — the last LMS class they attended (the hourly LMS check);
     a meeting  `meeting_stage_at` — when the mentor filled in their latest meeting's outcome (students/meetingOutcomes.ts).
   "Nothing done" = none of the four since then. Follow-ups and changes to the student do not count.
   scripts/last-call-backfill.ts fills `last_call_at` and `last_whatsapp_at` in for what came before they were kept.
──────────────────────────────────────────────────────────────────────────── */

/** Marks each student's last answered call at `at` (an ISO time), or later if there already was one. Never throws. */
export const noteAnsweredCalls = (calls: { id: unknown; at?: string }[]) => noteLatest("last_call_at", calls);
/** Marks each student's last WhatsApp message sent to them. Never throws. */
export const noteWhatsAppSent = (sent: { id: unknown; at?: string }[]) => noteLatest("last_whatsapp_at", sent);

async function noteLatest(field: "last_call_at" | "last_whatsapp_at", calls: { id: unknown; at?: string }[]): Promise<void> {
  try {
    const latest = new Map<string, string>();
    for (const c of calls) {
      const id = String(c.id ?? "");
      if (!id || !c.at || Number.isNaN(Date.parse(c.at))) continue;
      const at = new Date(c.at).toISOString();
      if ((latest.get(id) ?? "") < at) latest.set(id, at);
    }
    const ops = [...latest.entries()].flatMap(([id, at]) => {
      const oid = toObjectId(id);
      return oid ? [{ updateOne: { filter: { _id: oid }, update: { $max: { [field]: at } } } }] : [];
    });
    if (ops.length) await col("students").bulkWrite(ops as any, { ordered: false });
  } catch (err) {
    console.error(`[student contact] could not note ${field}`, err);
  }
}

/** The three, as Mongo: nothing of that kind since they were given to their CS (or ever). */
const notSince = (path: string) => ({
  $or: [{ [path]: { $in: [null, ""] } }, { $expr: { $lt: [{ $ifNull: [`$${path}`, ""] }, { $ifNull: ["$assigned_at", ""] }] } }],
});
export const MISSING: Record<"call" | "whatsapp" | "class" | "meeting", Record<string, any>> = {
  call: notSince("last_call_at"),
  whatsapp: notSince("last_whatsapp_at"),
  class: notSince("lms_classes.last_attended_at"),
  meeting: notSince("meeting_stage_at"),
};
/** Nothing done: no call, no WhatsApp, no class and no meeting since given to their CS. */
export const NOTHING_DONE = { $and: [MISSING.call, MISSING.whatsapp, MISSING.class, MISSING.meeting] };
export const SOMETHING_DONE = { $nor: [NOTHING_DONE] };
