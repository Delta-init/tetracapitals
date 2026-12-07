import { connectDb, closeDb, col } from "../db";
import { toObjectId } from "../lib/id";
import { NOTHING_DONE } from "../students/touch";

/* ────────────────────────────────────────────────────────────────────────────
   Fills in `last_call_at` on every student (2026-12-07; students/touch.ts): their last ANSWERED 3CX call, from
   student_calls. Only moves the date forward ($max) — never back, never removed. Nothing else on the student changes.
   With it, "Nothing done" on the Students page — no answered call, no class, no meeting since given to their CS — is
   right for the time before it was kept.

   Reads and prints only, unless --apply. Run it from backend/ on the server:

     bun src/scripts/last-call-backfill.ts            # what it would do
     bun src/scripts/last-call-backfill.ts --apply    # write it
──────────────────────────────────────────────────────────────────────────── */

const apply = process.argv.includes("--apply");
await connectDb();
try {
  const rows = (await col("student_calls").aggregate([
    { $match: { status: "answered", student_id: { $nin: [null, ""] } } },
    { $group: { _id: "$student_id", at: { $max: "$started_at" } } },
  ]).toArray()) as any[];
  const students = new Map(((await col("students").find({}, { projection: { last_call_at: 1 } }).toArray()) as any[]).map((s) => [String(s._id), String(s.last_call_at ?? "")]));
  const ops: any[] = [];
  for (const r of rows) {
    const id = String(r._id), at = r.at ? new Date(r.at).toISOString() : "";
    if (!at || !students.has(id) || at <= (students.get(id) ?? "")) continue;
    const oid = toObjectId(id);
    if (oid) ops.push({ updateOne: { filter: { _id: oid }, update: { $max: { last_call_at: at } } } });
  }
  const before = await col("students").countDocuments(NOTHING_DONE);
  console.log(`Students: ${students.size}. With an answered call on record: ${rows.length}. ${ops.length} ${apply ? "get" : "would get"} a later last_call_at.`);
  if (apply && ops.length) {
    for (let i = 0; i < ops.length; i += 500) await col("students").bulkWrite(ops.slice(i, i + 500), { ordered: false });
    console.log(`Written: ${ops.length}. Nothing done since given to their CS: ${before} before → ${await col("students").countDocuments(NOTHING_DONE)} now.`);
  } else {
    console.log(`Nothing done since given to their CS, as it stands: ${before}. Nothing written${apply ? "" : " — run with --apply to write it"}.`);
  }
} finally {
  await closeDb();
}
