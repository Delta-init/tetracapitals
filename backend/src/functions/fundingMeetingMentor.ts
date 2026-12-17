import { col } from "../db";
import { json, error, forbidden, notFound } from "../lib/response";
import { serialize, toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";

/* ────────────────────────────────────────────────────────────────────────────
   "Meeting By" on a funding request, changed after it was made (2026-12-17).

     POST /api/functions/setFundingMeetingMentor { id, meetingMentorId }
          meetingMentorId: a mentor's user id, or null / "" to clear it

   Only "Meeting By" (meeting_mentor_id / meeting_mentor_name) changes — the
   amount, status and everything else stay as they are. A CS Manager or a Super
   Admin may change it, on any request. The mentor must be a mentor (any role
   with "mentor" in it), the same people the request form offers. Each change
   is written to the log, before and after.

   A deposit already sent to Delta finance keeps the name it was sent with
   there; this changes the portal's record.
──────────────────────────────────────────────────────────────────────────── */

export const MEETING_MENTOR_EDITORS = ["super_admin", "cs_manager"];

export async function setFundingMeetingMentor(req: Request, caller: AuthUser): Promise<Response> {
  if (!MEETING_MENTOR_EDITORS.includes(String(caller.app_role))) {
    return forbidden("Only a CS Manager or a Super Admin can change who took the meeting");
  }
  const body: any = await req.json().catch(() => null);
  const oid = toObjectId(String(body?.id ?? ""));
  if (!oid) return error("id is required", 400);

  const before: any = await col("funding_transactions").findOne({ _id: oid });
  if (!before) return notFound("Funding request not found");

  const wanted = String(body?.meetingMentorId ?? "").trim();
  let mentorId: string | null = null, mentorName: string | null = null;
  if (wanted) {
    const mid = toObjectId(wanted);
    const mentor: any = mid ? await col("users").findOne({ _id: mid }, { projection: { full_name: 1, app_role: 1 } }) : null;
    if (!mentor) return error("That mentor was not found", 400);
    if (!/mentor/.test(String(mentor.app_role ?? ""))) return error("Only a mentor can be the one who took the meeting", 400);
    mentorId = String(mentor._id);
    mentorName = String(mentor.full_name ?? "") || null;
  }

  if ((before.meeting_mentor_id ?? null) === mentorId) {
    return json({ ok: true, unchanged: true, transaction: serialize(before) });
  }

  const now = new Date().toISOString();
  await col("funding_transactions").updateOne({ _id: oid }, {
    $set: {
      meeting_mentor_id: mentorId, meeting_mentor_name: mentorName,
      updated_date: now, last_edited_by_id: caller.id, last_edited_by_name: caller.full_name, last_edited_at: now,
    },
  });
  await col("logs").insertOne({
    timestamp: now,
    user_id: caller.id, user_email: caller.email, user_name: caller.full_name, user_role: caller.app_role,
    action_type: "edit_funding_meeting_mentor",
    entity_type: "FundingTransaction",
    entity_id: String(oid),
    details: JSON.stringify({
      student: before.student_name, student_code: before.student_code,
      changes: { meeting_mentor_name: { before: before.meeting_mentor_name ?? null, after: mentorName } },
    }),
    success: true,
    created_date: now,
  } as any);

  const after = await col("funding_transactions").findOne({ _id: oid });
  return json({ ok: true, transaction: serialize(after) });
}
