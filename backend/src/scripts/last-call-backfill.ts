import { connectDb, closeDb, col } from "../db";
import { toObjectId } from "../lib/id";
import { NOTHING_DONE } from "../students/touch";

/* ────────────────────────────────────────────────────────────────────────────
   Fills in, on every student (2026-12-07; students/touch.ts), what "Nothing done" on the Students page needs from
   before it was kept:
     last_call_at       their last ANSWERED 3CX call (student_calls);
     last_whatsapp_at   their last WhatsApp message SENT to them (whatsapp_messages, out).
   Only moves each date forward ($max) — never back, never removed. Nothing else on the student changes.

   Reads and prints only, unless --apply. Run it from backend/ on the server:

     bun src/scripts/last-call-backfill.ts            # what it would do
     bun src/scripts/last-call-backfill.ts --apply    # write it
──────────────────────────────────────────────────────────────────────────── */

const apply = process.argv.includes("--apply");
await connectDb();
try {
  const calls = new Map(((await col("student_calls").aggregate([
    { $match: { status: "answered", student_id: { $nin: [null, ""] } } },
    { $group: { _id: "$student_id", at: { $max: "$started_at" } } },
  ]).toArray()) as any[]).map((r) => [String(r._id), r.at ? new Date(r.at).toISOString() : ""]));
  const whatsapp = new Map(((await col("whatsapp_messages").aggregate([
    { $match: { direction: "out", "student_ids.0": { $exists: true } } },
    { $unwind: "$student_ids" },
    { $group: { _id: "$student_ids", at: { $max: "$at" } } },
  ]).toArray()) as any[]).map((r) => [String(r._id), r.at ? new Date(r.at).toISOString() : ""]));

  const students = (await col("students").find({}, { projection: { last_call_at: 1, last_whatsapp_at: 1 } }).toArray()) as any[];
  const ops: any[] = [];
  let callN = 0, waN = 0;
  for (const s of students) {
    const id = String(s._id), set: Record<string, string> = {};
    const c = calls.get(id), w = whatsapp.get(id);
    if (c && c > String(s.last_call_at ?? "")) { set.last_call_at = c; callN++; }
    if (w && w > String(s.last_whatsapp_at ?? "")) { set.last_whatsapp_at = w; waN++; }
    const oid = toObjectId(id);
    if (oid && Object.keys(set).length) ops.push({ updateOne: { filter: { _id: oid }, update: { $max: set } } });
  }
  const before = await col("students").countDocuments(NOTHING_DONE);
  console.log(`Students: ${students.length}. ${callN} ${apply ? "get" : "would get"} a later last call, ${waN} a later last WhatsApp sent.`);
  if (apply && ops.length) {
    for (let i = 0; i < ops.length; i += 500) await col("students").bulkWrite(ops.slice(i, i + 500), { ordered: false });
    console.log(`Written: ${ops.length} students. Nothing done since given to their CS: ${before} before → ${await col("students").countDocuments(NOTHING_DONE)} now.`);
  } else {
    console.log(`Nothing done since given to their CS, as it stands: ${before}. Nothing written${apply ? "" : " — run with --apply to write it"}.`);
  }
} finally {
  await closeDb();
}
