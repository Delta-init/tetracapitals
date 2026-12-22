/**
 * The sales-close bonus of every student whose MT5 account the MT5 Desk already collected (the user, 2026-12-23:
 * "currently collected all MT5 accounts' users' bonus need to raise also — first list them using a script").
 *
 * Since the desk raises the bonus with the account (students/mt5CallBonus.ts), accounts collected before that have
 * theirs still waiting. For each collected MT5 call this lists the student's bonus as finance / the sales CRM sent it:
 *   - to raise now (the whole of it, or half while the course is part paid, AED 2,000+);
 *   - waiting for the course's payment (under AED 2,000 paid) — left;
 *   - already raised, or no bonus on record — left.
 * --apply raises the ones to raise, the way the desk's "Raise bonus" does: raiseSalesBonusCredits (once per invoice, a
 * credit only, straight to MT5 Approvals), into the MT5 login the call collected, as the desk person who collected it
 * (--as=<email> for calls whose desk person is gone), with a line in the student's history. The amount is the bonus's
 * own. Nobody is notified. Safe to run again: an invoice already raised is never raised twice.
 *
 *   cd backend
 *   bun src/scripts/raise-collected-mt5-bonuses.ts [--out=<list.csv>]            lists them — nothing is written
 *   bun src/scripts/raise-collected-mt5-bonuses.ts --expect=<N> --apply          raises the N requests the list showed
 */
import { writeFileSync } from "node:fs";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { salesBonusOf, raiseSalesBonusCredits } from "../functions/studentFollowups";
import { halfOf, owedText } from "../students/salesBonusPaid";
import { MT5_LOGIN, mt5LoginOf } from "../students/mt5";
import { recordHistory } from "../students/history";

const apply = process.argv.includes("--apply");
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const asEmail = option("as")?.trim().toLowerCase();
const expect = option("expect") === undefined ? null : Number(option("expect"));
const out = option("out");
if (apply && (expect === null || !Number.isInteger(expect))) { console.error("--apply needs --expect=<N>: how many requests the list said it would raise"); process.exit(1); }
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const money = (amount: number, currency: string) => (currency === "USD" ? `$${amount.toLocaleString("en-US")}` : `${currency} ${amount.toLocaleString("en-US")}`);
const usdOf = (amount: number, currency: string) => (currency === "USD" ? amount : amount / 3.67);
const csv = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

await connectDb();
console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);
let failed = false;
try {
  const asUser: any = asEmail ? await col("users").findOne({ email: asEmail, status: { $ne: "inactive" } }, { projection: { full_name: 1, email: 1, app_role: 1 } }) : null;
  if (asEmail && !asUser) throw new Error(`No active portal user ${asEmail}`);
  const authOf = (u: any): AuthUser => ({ id: String(u._id), email: u.email, full_name: u.full_name, app_role: u.app_role } as AuthUser);

  // The latest collected call per student: its MT5 login is the one the bonus goes to.
  const calls = (await col("mt5_calls").find({ status: "collected" }).sort({ done_at: -1 }).toArray()) as any[];
  const latest = new Map<string, any>();
  for (const c of calls) if (!latest.has(String(c.student_id))) latest.set(String(c.student_id), c);

  type Row = { state: "raise" | "held" | "raised" | "none" | "left"; code: string; name: string; cs: string; desk: string; done: string; login: string; what: string; usd: number; why: string };
  const rows: Row[] = [];
  const todo: { call: any; student: any; login: string; invoices: string[]; user: AuthUser; what: string }[] = [];
  for (const c of latest.values()) {
    const student: any = await col("students").findOne({ _id: toObjectId(String(c.student_id)) as any });
    const base = { code: String(c.student_code ?? ""), name: String(c.student_name ?? ""), cs: String(c.cs_name ?? ""), desk: String(c.done_by_name || c.desk_name || ""), done: String(c.done_at ?? "").slice(0, 10), login: String(c.mt5_login ?? "") };
    if (!student) { rows.push({ ...base, state: "left", what: "", usd: 0, why: "the student is no longer there" }); continue; }
    const credits = (await col("funding_transactions").find({ bonus_credit: "sales_close", student_id: String(student._id) }, { projection: { sales_close: 1, status: 1, amount_original: 1, amount_currency: 1, bonus_part: 1 } }).toArray()) as any[];
    const raisedFor = new Set(credits.map((t) => String(t.sales_close?.invoice_id ?? "")));
    const given = salesBonusOf(student).filter((b: any) => b.given && b.amount > 0);
    const ready = given.filter((b: any) => !raisedFor.has(b.invoice_id) && b.stage !== "held");
    const held = given.filter((b: any) => !raisedFor.has(b.invoice_id) && b.stage === "held");
    for (const b of held) rows.push({ ...base, state: "held", what: `${b.course || "course"} ${b.invoice_number} ${money(b.amount, b.currency)}`, usd: usdOf(b.amount, b.currency), why: `${owedText(b.owed_minor, b.fee_currency)} still owed on the course` });
    if (!ready.length) {
      if (!held.length) rows.push({ ...base, state: credits.length ? "raised" : "none", what: credits.map((t) => `${t.sales_close?.invoice_number ?? ""} ${money(Number(t.amount_original) || 0, String(t.amount_currency || "USD"))} ${String(t.status).toLowerCase()}`).join("; "), usd: 0, why: credits.length ? "already raised" : "no bonus from finance / the sales CRM" });
      continue;
    }
    const now = (b: any) => (b.stage === "half" ? halfOf(b.amount) : b.amount);
    const what = ready.map((b: any) => `${b.course || "course"} ${b.invoice_number} ${money(now(b), b.currency)}${b.stage === "half" ? ` (first half of ${money(b.amount, b.currency)})` : ""}`).join(", ");
    const usd = ready.reduce((n: number, b: any) => n + usdOf(now(b), b.currency), 0);
    const login = mt5LoginOf(c.mt5_login);
    const deskUser: any = c.done_by_id ? await col("users").findOne({ _id: toObjectId(String(c.done_by_id)) as any, status: { $ne: "inactive" } }, { projection: { full_name: 1, email: 1, app_role: 1 } }) : null;
    const by = deskUser ?? asUser;
    if (!MT5_LOGIN.test(login)) { rows.push({ ...base, state: "left", what, usd, why: "the call has no MT5 login" }); continue; }
    if (!by) { rows.push({ ...base, state: "left", what, usd, why: `${base.desk || "the desk person"} is no longer active — give --as=<email> to raise it as someone` }); continue; }
    rows.push({ ...base, state: "raise", what, usd, why: `as ${by.full_name}` });
    todo.push({ call: c, student, login, invoices: ready.map((b: any) => String(b.invoice_id)), user: authOf(by), what });
  }

  const of = (s: Row["state"]) => rows.filter((r) => r.state === s);
  const line = (r: Row) => `  ${r.code.padEnd(9)} ${r.name.slice(0, 30).padEnd(30)} MT5 ${r.login.padEnd(10)} ${r.what}${r.why ? `  — ${r.why}` : ""}  [CS ${r.cs} · desk ${r.desk} · ${r.done}]`;
  const requests = todo.reduce((n, t) => n + t.invoices.length, 0);
  const total = of("raise").reduce((n, r) => n + r.usd, 0);
  console.log(`Collected MT5 calls: ${calls.length} (${latest.size} students)`);
  console.log(`To raise: ${of("raise").length} students, ${requests} requests, about $${total.toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
  for (const r of of("raise")) console.log(line(r));
  console.log(`\nWaiting for the course's payment: ${of("held").length}`);
  for (const r of of("held")) console.log(line(r));
  console.log(`\nLeft: ${of("left").length}`);
  for (const r of of("left")) console.log(line(r));
  console.log(`\nAlready raised: ${of("raised").length} students  ·  no bonus on record: ${of("none").length} students`);
  if (out) {
    const head = ["State", "Student Code", "Student", "CS", "MT5 Desk", "Collected on", "MT5 login", "Bonus", "USD now", "Why"];
    const state = { raise: "To raise", held: "Waiting for payment", raised: "Already raised", none: "No bonus on record", left: "Left" };
    writeFileSync(out, [head.map(csv).join(","), ...rows.map((r) => [state[r.state], r.code, r.name, r.cs, r.desk, r.done, r.login, r.what, r.usd ? r.usd.toFixed(2) : "", r.why].map(csv).join(","))].join("\n") + "\n");
    console.log(`\nList written to ${out}`);
  }

  if (!apply) console.log(`\nNothing was written. To raise them: --expect=${requests} --apply`);
  else if (requests !== expect) { console.log(`\nStopped — the list has ${requests} requests to raise, not the ${expect} expected. Nothing was written.`); failed = true; }
  else {
    let raised = 0;
    for (const t of todo) {
      const n = await raiseSalesBonusCredits(t.student, t.login, t.user, { only: new Set(t.invoices), via: `Raised for an MT5 account the MT5 Desk had collected (${t.user.full_name}).` });
      raised += n;
      if (n) await recordHistory([{
        student_id: String(t.student._id), at: new Date().toISOString(), type: "bonus_sent", by_id: t.user.id, by_name: t.user.full_name,
        text: `Sales-close bonus sent for credit in MT5 ${t.login} by the MT5 Desk — ${t.what}`.slice(0, 400),
      } as any]);
    }
    console.log(`\nRaised ${raised} request(s) — they are on MT5 Approvals.`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  failed = true;
} finally {
  await closeDb();
}
process.exit(failed ? 1 : 0);
