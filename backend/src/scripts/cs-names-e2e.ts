/**
 * students/csNames.ts — the name each student shows for their CS, senior mentor and Common CS follows the account:
 * scripts/refresh-cs-names.ts dry run writes nothing, --apply fixes only those copies (not deposits), running again
 * changes nothing; renaming through Edit User (updateUser) or the User entity puts the new name on their students at
 * once and leaves other people's students alone. Scratch database only:
 *   MONGO_URI=mongodb://127.0.0.1:27099 MONGO_DB=cs_names_e2e bun --no-env-file src/scripts/cs-names-e2e.ts
 */
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error("Refusing to run"); process.exit(1); }
let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); } else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const client = await new MongoClient(uri).connect();
const db = client.db(dbName);
await db.dropDatabase();

const u = (name: string, app_role = "cs") => ({ _id: new ObjectId(), full_name: name, email: `${name.replace(/\W/g, "").toLowerCase()}@e2e.test`, app_role, status: "active" });
const renamed = u("New Person"), other = u("Steady CS"), senior = u("Senior Now", "senior_mentor"), admin = u("Admin", "super_admin");
await db.collection("users").insertMany([renamed, other, senior, admin] as any[]);
const st = (code: string, extra: any) => ({ _id: new ObjectId(), student_code: code, full_name: code, status: "ACTIVE", ...extra });
const a = st("A", { primary_mentor_id: String(renamed._id), primary_mentor_name: "Old Person", senior_mentor_id: String(senior._id), senior_mentor_name: "Senior Before" });
const b = st("B", { primary_mentor_id: String(renamed._id), primary_mentor_name: "Old Person", common_cs: [{ id: String(other._id), name: "Steady CS" }] });
const c = st("C", { primary_mentor_id: String(other._id), primary_mentor_name: "Steady CS", common_cs: [{ id: String(renamed._id), name: "Old Person", team_name: "T" }, { id: String(other._id), name: "Steady CS" }] });
const d = st("D", { primary_mentor_id: String(other._id), primary_mentor_name: "Steady CS" });
await db.collection("students").insertMany([a, b, c, d] as any[]);
const tx = { _id: new ObjectId(), type: "DEPOSIT", student_id: String(a._id), primary_mentor_id: String(renamed._id), primary_mentor_name: "Old Person", initiating_mentor_name: "Old Person" };
await db.collection("funding_transactions").insertOne(tx as any);
const get = async (s: any) => (await db.collection("students").findOne({ _id: s._id })) as any;

const run = async (...args: string[]) => {
  const p = Bun.spawn(["bun", "--no-env-file", "src/scripts/refresh-cs-names.ts", ...args], { stdout: "pipe", stderr: "pipe", env: process.env });
  const out = await new Response(p.stdout).text() + await new Response(p.stderr).text(); await p.exited; return out;
};

let out = await run();
check("dry run: 2 as CS + 1 as Common CS for the renamed account", /New Person: 2 as CS, 1 as Common CS — showed "Old Person" ×3/.test(out), out);
check("…and the senior mentor", /Senior Now: 1 as senior mentor — showed "Senior Before" ×1/.test(out), out);
check("…would change 4", /Would change 4 name\(s\)/.test(out), out);
check("…writing nothing", (await get(a)).primary_mentor_name === "Old Person");

out = await run("--apply");
check("--apply: changed 4", /Changed 4 name\(s\)/.test(out), out);
check("…CS name on both students", (await get(a)).primary_mentor_name === "New Person" && (await get(b)).primary_mentor_name === "New Person");
check("…senior mentor name", (await get(a)).senior_mentor_name === "Senior Now");
const cc = (await get(c)).common_cs;
check("…only that Common CS entry, its other fields kept", cc[0].name === "New Person" && cc[0].team_name === "T" && cc[1].name === "Steady CS", JSON.stringify(cc));
check("…which CS has each student unchanged", (await get(a)).primary_mentor_id === String(renamed._id) && (await get(c)).primary_mentor_id === String(other._id));
const t2: any = await db.collection("funding_transactions").findOne({ _id: tx._id });
check("…deposits keep the name they were made with", t2.primary_mentor_name === "Old Person" && t2.initiating_mentor_name === "Old Person");
check("running again changes nothing", /Every student already shows the right names/.test(await run("--apply")));

// Renaming through Edit User.
const { connectDb, closeDb } = await import("../db");
const { updateUser } = await import("../functions/updateUser");
await connectDb();
const caller: any = { id: String(admin._id), email: admin.email, full_name: "Admin", app_role: "super_admin" };
const call = (body: any) => updateUser(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }), caller);
let res = await call({ userId: String(renamed._id), userData: { full_name: "  Renamed Again " } });
check("Edit User rename: 200", res.status === 200, String(res.status));
check("…their students show it at once (trimmed)", (await get(a)).primary_mentor_name === "Renamed Again" && (await get(b)).primary_mentor_name === "Renamed Again");
check("…and as Common CS", (await get(c)).common_cs[0].name === "Renamed Again");
check("…other people's students untouched", (await get(d)).primary_mentor_name === "Steady CS" && (await get(c)).primary_mentor_name === "Steady CS");
res = await call({ userId: String(renamed._id), userData: { extension: "123" } });
check("an edit without a name changes no student", res.status === 200 && (await get(a)).primary_mentor_name === "Renamed Again");
await call({ userId: String(renamed._id), userData: { full_name: "   " } });
check("a blank name never blanks the students", (await get(a)).primary_mentor_name === "Renamed Again");

// Renaming through the User entity (PATCH /api/entities/User/:id).
const { refreshStudentCsNames } = await import("../students/csNames");
await db.collection("users").updateOne({ _id: other._id }, { $set: { full_name: "Steady Renamed" } });
await refreshStudentCsNames([String(other._id)], true);
check("entity rename path: their students + Common CS follow", (await get(d)).primary_mentor_name === "Steady Renamed" && (await get(b)).common_cs[0].name === "Steady Renamed");
await closeDb();

await client.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
