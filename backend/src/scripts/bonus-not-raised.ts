/**
 * Who on the "Need to create MT5 ID" sheet has never had a Bonus request raised (2026-12-18). READ ONLY.
 *
 * Each row is found in the portal by its MT5 ID (mt5_accounts), else its email, else its phone (last 9 digits).
 * A student counts as raised when any BONUS funding request of theirs is not Rejected / Cancelled; one whose bonus
 * requests were all rejected is listed apart, since they need raising again too.
 *
 *   cd backend
 *   bun src/scripts/bonus-not-raised.ts <sheet.csv>                  counts only
 *   bun src/scripts/bonus-not-raised.ts <sheet.csv> --list           and each student
 *   bun src/scripts/bonus-not-raised.ts <sheet.csv> --out=<file.csv> and a CSV of those to raise
 *
 * The CSV is the sheet "Need to create MT5 ID" saved as CSV (columns: Student Name, Bonus Pending (USD), Bonus Status,
 * Phone, Email, MT5 ID, Contact person, Remarks, CSE). Uses the API's database (MONGO_URI / MONGO_DB in .env).
 */
import { connectDb, col, closeDb } from "../db";

const file = process.argv[2];
const list = process.argv.includes("--list");
const out = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
if (!file) { console.error("usage: bun src/scripts/bonus-not-raised.ts <sheet.csv> [--list] [--out=file.csv]"); process.exit(1); }

/** A CSV line, quotes and all. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const tail9 = (p: unknown) => String(p ?? "").replace(/\D/g, "").slice(-9);
const csvCell = (v: unknown) => /[",\n]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? "");

const [head, ...body] = parseCsv(await Bun.file(file).text());
const at = (name: string) => head!.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
const C = { name: at("Student Name"), bonus: at("Bonus Pending (USD)"), phone: at("Phone"), email: at("Email"), mt5: at("MT5 ID"), cse: at("CSE"), remarks: at("Remarks") };
if (C.name < 0 || C.email < 0 || C.mt5 < 0) { console.error("The CSV needs Student Name, Email and MT5 ID columns"); process.exit(1); }

await connectDb();
const students = (await col("students").find({}, { projection: { full_name: 1, student_code: 1, email: 1, phone: 1, primary_mentor_name: 1, not_student: 1 } }).toArray()) as any[];
const byEmail = new Map<string, any>(), byPhone = new Map<string, any>(), byId = new Map<string, any>();
for (const s of students) {
  if (s.not_student === true) continue;
  byId.set(String(s._id), s);
  for (const e of String(s.email ?? "").toLowerCase().match(/[^\s,;<>]+@[^\s,;<>]+/g) ?? []) if (!byEmail.has(e)) byEmail.set(e, s);
  for (const p of String(s.phone ?? "").split(/[\n\r/,;|]+/)) { const k = tail9(p); if (k.length === 9 && !byPhone.has(k)) byPhone.set(k, s); }
}
const mt5 = new Map(((await col("mt5_accounts").find({}, { projection: { student_id: 1, mt5_login: 1 } }).toArray()) as any[]).map((a) => [String(a.mt5_login), String(a.student_id)]));

// "$1,200.00" → 1200; anything that isn't an amount (the sheet's second list has an email in that column) → 0.
const amount = (v: string) => /^\s*\$?\s*-?[\d,]+(\.\d+)?\s*$/.test(String(v)) ? Number(String(v).replace(/[^0-9.-]/g, "")) || 0 : 0;
type Row = { name: string; bonus: string; email: string; phone: string; mt5: string; cse: string; remarks: string; student?: any; how?: string };
const rows: Row[] = body.map((r) => ({
  name: r[C.name]?.trim() ?? "", bonus: r[C.bonus] ?? "", email: (r[C.email] ?? "").trim().toLowerCase(), phone: r[C.phone] ?? "",
  mt5: String(r[C.mt5] ?? "").replace(/\.0$/, "").trim(), cse: r[C.cse] ?? "", remarks: r[C.remarks] ?? "",
}));
for (const r of rows) {
  const viaMt5 = r.mt5 && mt5.get(r.mt5) ? byId.get(mt5.get(r.mt5)!) : null;
  r.student = viaMt5 ?? byEmail.get(r.email) ?? byPhone.get(tail9(r.phone)) ?? null;
  r.how = viaMt5 ? "MT5 ID" : r.student && byEmail.get(r.email) === r.student ? "email" : r.student ? "phone" : "";
}

// A student on the sheet twice (it holds two lists) counts once — the row with a bonus amount, else the first.
{
  const keep = new Map<string, Row>();
  for (const r of rows) {
    if (!r.student) continue;
    const k = String(r.student._id), had = keep.get(k);
    if (!had || (!amount(had.bonus) && amount(r.bonus))) keep.set(k, { ...r, mt5: r.mt5 || had?.mt5 || "" });
    else if (!had.mt5 && r.mt5) had.mt5 = r.mt5;
  }
  const dupes = rows.filter((r) => r.student).length - keep.size;
  rows.splice(0, rows.length, ...keep.values(), ...rows.filter((r) => !r.student));
  if (dupes) console.log(`(${dupes} sheet rows were the same student again — each counted once)`);
}
const ids = [...new Set(rows.filter((r) => r.student).map((r) => String(r.student._id)))];
const bonuses = (await col("funding_transactions").find({ type: "BONUS", student_id: { $in: ids } }, { projection: { student_id: 1, status: 1 } }).toArray()) as any[];
const live = new Set(bonuses.filter((b) => !["REJECTED", "CANCELLED"].includes(String(b.status))).map((b) => String(b.student_id)));
const any = new Set(bonuses.map((b) => String(b.student_id)));

const notFound = rows.filter((r) => !r.student);
const raised = rows.filter((r) => r.student && live.has(String(r.student._id)));
const onlyRejected = rows.filter((r) => r.student && !live.has(String(r.student._id)) && any.has(String(r.student._id)));
const never = rows.filter((r) => r.student && !any.has(String(r.student._id)));
const toRaise = [...never, ...onlyRejected];
const usd = (rs: Row[]) => rs.reduce((t, r) => t + amount(r.bonus), 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

console.log(`Students on the sheet:              ${rows.length}`);
console.log(`Found in the portal:                ${rows.length - notFound.length}  (MT5 ID ${rows.filter((r) => r.how === "MT5 ID").length}, email ${rows.filter((r) => r.how === "email").length}, phone ${rows.filter((r) => r.how === "phone").length})`);
console.log(`Bonus request already raised:       ${raised.length}`);
console.log(`NEVER raised — need raising:        ${never.length}   ($${usd(never)})`);
console.log(`Only rejected ones — raise again:   ${onlyRejected.length}   ($${usd(onlyRejected)})`);
console.log(`Not found in the portal:            ${notFound.length}`);
console.log(`TOTAL to raise:                     ${toRaise.length}   ($${usd(toRaise)})`);

if (list) {
  const show = (title: string, rs: Row[]) => {
    if (!rs.length) return;
    console.log(`\n${title} (${rs.length})`);
    for (const r of rs) console.log(`  ${(r.student?.student_code ?? "-").padEnd(9)} ${r.name.slice(0, 28).padEnd(28)} $${amount(r.bonus).toFixed(2).padEnd(9)} MT5 ${r.mt5.padEnd(8)} CS ${r.student?.primary_mentor_name ?? r.cse}`);
  };
  show("NEVER raised", never); show("Only rejected", onlyRejected); show("Not found in the portal", notFound);
}
if (out) {
  const lines = [["Student Code", "Student Name", "Bonus Pending (USD)", "MT5 ID", "Email", "Phone", "CS", "Why", "Matched by"].join(",")];
  for (const [why, rs] of [["Never raised", never], ["Only rejected", onlyRejected], ["Not found in portal", notFound]] as const) {
    for (const r of rs) lines.push([r.student?.student_code ?? "", r.name, amount(r.bonus), r.mt5, r.email, r.phone, r.student?.primary_mentor_name ?? r.cse, why, r.how ?? ""].map(csvCell).join(","));
  }
  await Bun.write(out, lines.join("\n") + "\n");
  console.log(`\nWritten: ${out}`);
}
await closeDb();
