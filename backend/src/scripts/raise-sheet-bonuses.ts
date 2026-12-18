/**
 * Raise the sales-close (onboarding) bonus for the students on the MT5 ID sheet who never had one raised (2026-12-18).
 *
 * Input: the CSV bonus-not-raised.ts writes (--out=…): Student Code, MT5 ID and "Why"; only the "Never raised" rows
 * are taken. Each student's bonus is raised the way the Bonus pending badge raises it — raiseSalesBonusCredits
 * (functions/studentFollowups.ts): what finance says was promised at the close, once per invoice, half or held while
 * the course is part paid, straight to MT5 Approvals for a broker admin to credit. A credit only: no commission on it.
 *
 * The MT5 login: the sheet's MT5 ID (kept as the student's, as the badge keeps one — never another student's), else the
 * student's own. A student with no login, or no bonus promised in finance's data, or one still held, is left and said.
 *
 *   cd backend
 *   bun src/scripts/raise-sheet-bonuses.ts <bonus-to-raise.csv>                          shows what it would raise
 *   bun src/scripts/raise-sheet-bonuses.ts <bonus-to-raise.csv> --as=<email> --apply     raises them, as that person
 *
 * --as: the portal user the requests are raised by (a Super Admin or the CS Manager doing it) — on each request and
 * in each student's history. Safe to run again: an invoice already raised is never raised twice.
 */
import { connectDb, col, closeDb } from "../db";
import type { AuthUser } from "../auth/middleware";
import { salesBonusOf, raiseSalesBonusCredits } from "../functions/studentFollowups";
import { MT5_LOGIN, mt5LoginOf, mt5Of, keepMt5 } from "../students/mt5";
import { recordHistory } from "../students/history";

const file = process.argv[2];
const apply = process.argv.includes("--apply");
const asEmail = process.argv.find((a) => a.startsWith("--as="))?.slice(5).trim().toLowerCase();
if (!file) { console.error("usage: bun src/scripts/raise-sheet-bonuses.ts <bonus-to-raise.csv> [--as=<email> --apply]"); process.exit(1); }
if (apply && !asEmail) { console.error("--apply needs --as=<email>: the portal user the requests are raised by"); process.exit(1); }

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
const money = (amount: number, currency: string) => (currency === "USD" ? `$${amount.toLocaleString("en-US")}` : `${currency} ${amount.toLocaleString("en-US")}`);

const [head, ...body] = parseCsv(await Bun.file(file).text());
const at = (name: string) => head!.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
const C = { code: at("Student Code"), mt5: at("MT5 ID"), why: at("Why") };
if (C.code < 0 || C.why < 0) { console.error("The CSV needs Student Code and Why columns (bonus-not-raised.ts --out=…)"); process.exit(1); }
const wanted = body.filter((r) => (r[C.why] ?? "").trim() === "Never raised" && (r[C.code] ?? "").trim());

await connectDb();
let user: AuthUser = { id: "", email: "", full_name: "Sheet bonus backfill", app_role: "super_admin" } as AuthUser;
if (asEmail) {
  const u: any = await col("users").findOne({ email: asEmail }, { projection: { full_name: 1, email: 1, app_role: 1, status: 1 } });
  if (!u || u.status === "inactive") { console.error(`No active portal user ${asEmail}`); await closeDb(); process.exit(1); }
  user = { id: String(u._id), email: u.email, full_name: u.full_name, app_role: u.app_role } as AuthUser;
}

// An MT5 ID on two rows of the sheet is a mistake on one of them: neither student's bonus goes to it until it is put right.
const sheetUses = new Map<string, number>();
for (const r of wanted) { const l = mt5LoginOf(C.mt5 >= 0 ? r[C.mt5] : ""); if (MT5_LOGIN.test(l)) sheetUses.set(l, (sheetUses.get(l) ?? 0) + 1); }

const done: string[] = [], skipped: string[] = [];
let raisedRequests = 0, usd = 0;
for (const r of wanted) {
  const code = r[C.code]!.trim();
  const student: any = await col("students").findOne({ student_code: code });
  const label = `${code.padEnd(9)} ${String(student?.full_name ?? "").slice(0, 26).padEnd(26)}`;
  if (!student) { skipped.push(`${label} not found by its code`); continue; }

  const promised = salesBonusOf(student).filter((b: any) => b.given && b.amount > 0);
  const already = new Set(((await col("funding_transactions").find({ student_id: String(student._id), bonus_credit: "sales_close" }, { projection: { "sales_close.invoice_id": 1 } }).toArray()) as any[])
    .map((t) => String(t.sales_close?.invoice_id ?? "")));
  const open = promised.filter((b: any) => !already.has(b.invoice_id));
  if (!promised.length) { skipped.push(`${label} no bonus promised in finance's data (course fees) — nothing to raise`); continue; }
  if (!open.length) { skipped.push(`${label} already raised for every invoice`); continue; }
  const ready = open.filter((b: any) => b.stage !== "held");
  if (!ready.length) { skipped.push(`${label} held — the course isn't paid enough yet (AED 2,000 for half)`); continue; }

  const sheetLogin = mt5LoginOf(C.mt5 >= 0 ? r[C.mt5] : "");
  if ((sheetUses.get(sheetLogin) ?? 0) > 1) { skipped.push(`${label} the sheet gives MT5 ${sheetLogin} to more than one student — check which is theirs, then run again`); continue; }
  const own = await mt5Of(String(student._id));
  let login = MT5_LOGIN.test(sheetLogin) ? sheetLogin : own[0] ?? "";
  if (!login) { skipped.push(`${label} no MT5 login (none on the sheet, none on the student) — book the MT5 call first`); continue; }

  const what = ready.map((b: any) => `${b.course || "course"} ${money(b.stage === "half" ? Math.round(b.amount * 50) / 100 : b.amount, b.currency)}${b.stage === "half" ? " (first half)" : ""}`).join(", ");
  if (!apply) {
    done.push(`${label} would raise ${what} → MT5 ${login}${login === sheetLogin && !own.includes(login) ? " (sheet's MT5, kept as theirs)" : ""}`);
    for (const b of ready) usd += (b.currency === "USD" ? b.amount : b.amount / 3.67) * (b.stage === "half" ? 0.5 : 1);
    continue;
  }

  if (login === sheetLogin && !own.includes(login)) {
    const kept = await keepMt5(student, login, { email: user.email, name: user.full_name }, "bonus from the MT5 ID sheet");
    if (kept === "taken") {
      if (!own[0]) { skipped.push(`${label} the sheet's MT5 ${login} is another student's, and they have none of their own`); continue; }
      login = own[0];
    }
  }
  const n = await raiseSalesBonusCredits(student, login, user, { via: `Raised from the MT5 ID sheet by ${user.full_name}.` });
  if (n) {
    raisedRequests += n;
    for (const b of ready) usd += (b.currency === "USD" ? b.amount : b.amount / 3.67) * (b.stage === "half" ? 0.5 : 1);
    await recordHistory([{
      student_id: String(student._id), at: new Date().toISOString(), type: "bonus_sent", by_id: user.id, by_name: user.full_name,
      text: `Sales-close bonus sent for credit in MT5 ${login} from the MT5 ID sheet — ${what}`.slice(0, 400),
    } as any]);
    done.push(`${label} raised ${what} → MT5 ${login}`);
  } else skipped.push(`${label} nothing raised (already there)`);
}

console.log(`${apply ? "APPLIED" : "DRY RUN — nothing written"}  ·  "Never raised" rows: ${wanted.length}`);
console.log(`${apply ? "Raised" : "Would raise"}: ${done.length} students${apply ? `, ${raisedRequests} requests` : ""}  ·  about $${usd.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
console.log(`Left: ${skipped.length}`);
console.log(`\n${apply ? "Raised" : "Would raise"}:`); for (const l of done) console.log(`  ${l}`);
console.log(`\nLeft, and why:`); for (const l of skipped) console.log(`  ${l}`);
if (!apply) console.log(`\nTo raise them: add --as=<your portal email> --apply`);
await closeDb();
