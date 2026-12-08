/**
 * Hard-deletes ONE student and everything filed under them (the user, 2026-12-08: "delete this student entirely").
 * Where a student is referred to comes from students/merge.ts REFS — every collection holding a student's id or code.
 *   - A record that is about this student only is deleted whole.
 *   - A shared record that names others too (a WhatsApp message to several students, a reminder batch…) keeps the
 *     others: only this student is taken out of its list. If that list ends up empty, the record is deleted.
 * Not touched: finance and the LMS (their own systems), and kept-whole copies of deleted funding requests.
 *
 *   cd backend
 *   bun src/scripts/delete-student.ts --code=STU-5274 --email=someone@example.com             shows what it would delete
 *   bun src/scripts/delete-student.ts --code=STU-5274 --email=someone@example.com --apply     deletes; saves a full copy in an undo file first
 *   bun src/scripts/delete-student.ts --undo=<file> [--apply]                                  puts back everything that file holds
 *
 * Code AND email must both match the same student, or nothing is done. Uses the API's database (MONGO_URI / MONGO_DB
 * from this folder's .env). Running it again finds nothing.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { EJSON } from "bson";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { REFS } from "../students/merge";

const apply = process.argv.includes("--apply");
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];

await connectDb();
try {
  console.log(`Database: ${host} / ${config.mongoDb}${apply ? "" : "   (dry run — nothing is changed without --apply)"}\n`);
  const undo = option("undo");
  if (undo) await putBack(undo);
  else await remove();
} finally {
  await closeDb();
}

async function remove() {
  const code = (option("code") ?? "").trim().toUpperCase();
  const email = (option("email") ?? "").trim().toLowerCase();
  if (!code || !email) throw new Error("Give both --code=STU-… and --email=…");
  const student: any = await col("students").findOne({ student_code: code });
  if (!student) { console.log(`No student ${code}. Nothing done.`); return; }
  if (String(student.email ?? "").trim().toLowerCase() !== email) {
    console.log(`${code} is ${student.full_name} <${student.email}> — not ${email}. Nothing done.`);
    return;
  }
  const id = String(student._id);
  const idValues: unknown[] = [id, student._id];
  console.log(`Student: ${code} · ${student.full_name} · ${student.email} · CS ${student.primary_mentor_name || "—"} · ${student.team_name || "no team"}\n`);

  type Plan = { col: string; label: string; del: any[]; pull: { doc: any; update: Record<string, unknown> }[] };
  const plans: Plan[] = [];
  for (const ref of REFS) {
    const paths = [...(ref.ids ?? []).map((p) => ({ p, values: idValues })), ...(ref.codes ?? []).map((p) => ({ p, values: [code] }))];
    const or = paths.map(({ p, values }) => ({ [p.replace(/\[\]/g, "")]: { $in: values } }));
    const docs = (await col(ref.col).find({ $or: or }).toArray()) as any[];
    if (!docs.length) continue;
    const plan: Plan = { col: ref.col, label: ref.label, del: [], pull: [] };
    for (const doc of docs) {
      // A plain field naming them → the record is theirs. Only list fields → take them out of each list.
      const plainHit = paths.some(({ p, values }) => !p.includes("[]") && matches(get(doc, p), values));
      if (plainHit) { plan.del.push(doc); continue; }
      const pull: Record<string, unknown> = {};
      let empties = false;
      for (const { p, values } of paths) {
        if (!p.includes("[]")) continue;
        const [arr, rest] = p.split("[]");
        const list = get(doc, arr);
        if (!Array.isArray(list)) continue;
        const inner = rest.replace(/^\./, "");
        const keep = list.filter((x) => !matches(inner ? get(x, inner) : x, values));
        if (keep.length === list.length) continue;
        if (!keep.length) empties = true;
        pull[arr] = keep;
      }
      if (empties || !Object.keys(pull).length) plan.del.push(doc);
      else plan.pull.push({ doc, update: pull });
    }
    plans.push(plan);
  }

  for (const p of plans) console.log(`  ${p.label.padEnd(48)} ${p.col.padEnd(26)} delete ${p.del.length}${p.pull.length ? `, take out of ${p.pull.length} shared` : ""}`);
  console.log(`  ${"The student".padEnd(48)} ${"students".padEnd(26)} delete 1`);
  if (!apply) { console.log("\nNothing changed. Run again with --apply to delete."); return; }

  const file = join(homedir(), `delete-student-${code}-${Date.now()}.json`);
  const copy = { code, email, at: new Date().toISOString(), docs: { students: [student], ...Object.fromEntries(plans.map((p) => [p.col, [...p.del, ...p.pull.map((x) => x.doc)]])) } };
  await Bun.write(file, EJSON.stringify(copy, { relaxed: false }));
  console.log(`\nUndo file (full copy of everything below): ${file}`);
  for (const p of plans) {
    if (p.del.length) await col(p.col).deleteMany({ _id: { $in: p.del.map((d) => d._id) } });
    for (const x of p.pull) await col(p.col).updateOne({ _id: x.doc._id }, { $set: x.update });
  }
  await col("students").deleteOne({ _id: student._id });
  console.log(`Deleted ${code} and ${plans.reduce((a, p) => a + p.del.length, 0)} records; taken out of ${plans.reduce((a, p) => a + p.pull.length, 0)} shared ones.`);
}

async function putBack(file: string) {
  const copy: any = EJSON.parse(await Bun.file(file).text(), { relaxed: false });
  for (const [name, docs] of Object.entries(copy.docs as Record<string, any[]>)) {
    console.log(`  ${name.padEnd(26)} put back ${docs.length}`);
    if (apply) for (const d of docs) await col(name).replaceOne({ _id: d._id }, d, { upsert: true });
  }
  console.log(apply ? `\nPut back ${copy.code}.` : "\nNothing changed. Run again with --apply to put it back.");
}

function get(o: any, path: string): unknown {
  return path.split(".").reduce((v: any, k) => (v == null ? undefined : v[k]), o);
}
function matches(v: unknown, values: unknown[]): boolean {
  if (v == null) return false;
  return values.some((x) => String(x) === String(v));
}
