/**
 * Puts each account's name now back on its students: the CS name, the senior
 * mentor name and each Common CS name stored on the student. Renaming an
 * account (giving a leaver's account to a new person, 2026-12-10) left the old
 * name showing on their students, here and in the LMS.
 *
 *   cd backend
 *   bun src/scripts/refresh-cs-names.ts            shows what it would change (writes nothing)
 *   bun src/scripts/refresh-cs-names.ts --apply    changes it
 *
 * Only the name changes — which CS has a student does not. Deposits, payments
 * and history keep the name they were made with. Safe to run again: a student
 * already showing the right name is not touched. The LMS picks the new names
 * up on its own within 10 minutes (students/lmsCs.ts).
 */
import { config } from "../config";
import { connectDb, closeDb } from "../db";
import { refreshStudentCsNames } from "../students/csNames";

const apply = process.argv.includes("--apply");
await connectDb();
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);

const fixes = await refreshStudentCsNames(null, apply);
let total = 0;
for (const f of fixes) {
  const n = f.primary + f.senior + f.common;
  total += n;
  const was = Object.entries(f.shown).map(([name, c]) => `"${name}" ×${c}`).join(", ");
  const parts = [f.primary && `${f.primary} as CS`, f.senior && `${f.senior} as senior mentor`, f.common && `${f.common} as Common CS`].filter(Boolean).join(", ");
  console.log(`  ${f.name}: ${parts} — showed ${was}`);
}
console.log(`\n${total ? (apply ? `Changed ${total} name(s)` : `Would change ${total} name(s)`) : "Every student already shows the right names"}.`);
if (total && !apply) console.log("Run again with --apply to change them.");
await closeDb();
