import { connectDb, closeDb, col } from "../db";
import { toObjectId } from "../lib/id";
import { TOUCH_HISTORY_TYPES } from "../students/touch";

/* ────────────────────────────────────────────────────────────────────────────
   Fills in `last_touched_at` on every student from what happened before it was kept (2026-12-07; students/touch.ts):
   the latest of a call with them (student_calls), a WhatsApp message sent to them (whatsapp_messages, out), a
   follow-up logged or updated (student_followups), and an action on them by a person (student_history). Only moves
   the date forward ($max) — never back, never removed. Nothing else on the student changes.

   Reads and prints only, unless --apply. Run it from backend/ on the server:

     bun src/scripts/last-touched-backfill.ts            # what it would do
     bun src/scripts/last-touched-backfill.ts --apply    # write it
──────────────────────────────────────────────────────────────────────────── */

const apply = process.argv.includes("--apply");
await connectDb();
try {
  const latest = new Map<string, string>();
  const keep = (id: unknown, at: unknown) => {
    const k = String(id ?? ""), t = typeof at === "string" ? at : at instanceof Date ? at.toISOString() : "";
    if (!k || !t || Number.isNaN(Date.parse(t))) return;
    const iso = new Date(t).toISOString();
    if ((latest.get(k) ?? "") < iso) latest.set(k, iso);
  };
  const max = async (collection: string, match: Record<string, unknown>, idPath: string, atExpr: unknown, unwind?: string) => {
    const rows = (await col(collection).aggregate([
      { $match: match },
      ...(unwind ? [{ $unwind: unwind }] : []),
      { $group: { _id: idPath, at: { $max: atExpr } } },
    ]).toArray()) as any[];
    for (const r of rows) keep(r._id, r.at);
    return rows.length;
  };
  const counts = {
    calls: await max("student_calls", { student_id: { $nin: [null, ""] } }, "$student_id", "$started_at"),
    whatsapp: await max("whatsapp_messages", { direction: "out", "student_ids.0": { $exists: true } }, "$student_ids", "$at", "$student_ids"),
    followups: await max("student_followups", { student_id: { $nin: [null, ""] } }, "$student_id", { $max: [{ $ifNull: ["$updated_date", ""] }, { $ifNull: ["$created_date", ""] }] }),
    history: await max("student_history", { by_id: { $nin: [null, ""] }, type: { $in: [...TOUCH_HISTORY_TYPES] } }, "$student_id", "$at"),
  };

  const students = (await col("students").find({}, { projection: { last_touched_at: 1, assigned_at: 1 } }).toArray()) as any[];
  let change = 0, untouchedBefore = 0, untouchedAfter = 0;
  const ops: any[] = [];
  for (const s of students) {
    const id = String(s._id), now = String(s.last_touched_at ?? ""), found = latest.get(id) ?? "", assigned = String(s.assigned_at ?? "");
    const next = found > now ? found : now;
    if (now < assigned || !now) untouchedBefore++;
    if (next < assigned || !next) untouchedAfter++;
    if (found && found > now) {
      change++;
      const oid = toObjectId(id);
      if (oid) ops.push({ updateOne: { filter: { _id: oid }, update: { $max: { last_touched_at: found } } } });
    }
  }
  console.log(`Students: ${students.length}. Touches found per student — calls ${counts.calls}, WhatsApp sent ${counts.whatsapp}, follow-ups ${counts.followups}, actions ${counts.history}.`);
  console.log(`${change} student(s) ${apply ? "get" : "would get"} a later last_touched_at. Untouched since given to their CS: ${untouchedBefore} now → ${untouchedAfter} after.`);
  if (apply && ops.length) {
    for (let i = 0; i < ops.length; i += 500) await col("students").bulkWrite(ops.slice(i, i + 500), { ordered: false });
    console.log(`Written: ${ops.length}.`);
  } else if (!apply) {
    console.log("Nothing written. Run with --apply to write it.");
  }
} finally {
  await closeDb();
}
