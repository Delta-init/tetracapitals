/**
 * Sales-close commission (functions/salesCloseCommission.ts, the user, 2026-12-25): the meeting mentor, the Chiefs and
 * the loyalty rows on every payment of a sales CRM's close of MSNR, DQMP, DGMP or DSLP — December 2026 on ("backfill
 * dec") — and the switch for the 10-minute worker that keeps it up afterwards.
 *
 *   cd backend
 *   bun src/scripts/sales-close-commission-backfill.ts                 shows what it would credit, payment by payment
 *   bun src/scripts/sales-close-commission-backfill.ts --apply         credits it, and switches the worker on
 *   bun src/scripts/sales-close-commission-backfill.ts --undo          shows what taking it all back would do
 *   bun src/scripts/sales-close-commission-backfill.ts --undo --apply  takes back every credit not paid out yet, and switches the worker off
 *
 * Root is asked for the payments (ROOT_ERP_API_URL / ROOT_ERP_SECRET, as the server has them). Running it twice credits
 * nothing twice: each payment is claimed once.
 */
import { config } from "../config";
import { connectDb, closeDb } from "../db";
import { syncSalesCloseCommission, undoSalesCloseCommission, switchOn, windowNow, FROM } from "../functions/salesCloseCommission";

const apply = process.argv.includes("--apply");
const undo = process.argv.includes("--undo");
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

await connectDb();
try {
  console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);
  if (undo) {
    const r = await undoSalesCloseCommission(apply);
    console.log(apply
      ? `Taken back: ${r.removed} credit(s) removed; ${r.kept} payment(s) kept (paid out already); ${r.claims} claim(s) cleared. The worker is off.`
      : `Would remove ${r.removed} credit(s) not paid out yet; ${r.kept} paid out would stay. Run again with --apply.`);
  } else {
    const { from, to } = windowNow();
    console.log(`Payments from ${FROM.slice(0, 10)} (Dubai) to ${to.toISOString().slice(0, 10)}, asked of Root\n`);
    const s = await syncSalesCloseCommission(from, to, { apply });
    for (const r of s.rows) {
      console.log(`${r.paidAt.slice(0, 10)}  ${r.crm.padEnd(6)}  ${r.student} — ${r.course}, AED ${money(r.aed)}: ${r.action}${r.why ? ` (${r.why})` : ""}`);
      for (const c of r.credits ?? []) console.log(`      ${c.position.padEnd(15)} ${c.to}: ${c.pct}% = $${money(c.usd)} (AED ${money(c.usd * 3.67)})`);
      for (const l of r.left ?? []) console.log(`      left out — ${l}`);
    }
    console.log(`\n${s.payments} payment(s) listed by Root. ${apply ? "Credited" : "Would credit"}: ${s.credited} payment(s), ${s.credits} credit(s), $${money(s.usd)} (AED ${money(s.usd * 3.67)}).`);
    console.log(`Already credited: ${s.already}. Not counted by the CRM yet: ${s.waiting}. ${apply ? "Taken back" : "Would take back"}: ${s.reversed}.`);
    if (s.errors.length) console.log(`\nRoot couldn't read: ${s.errors.join("; ")} — run again once it can.`);
    if (apply) {
      await switchOn("sales-close-commission-backfill");
      console.log("\nThe worker is on: new payments are credited every 10 minutes.");
    } else {
      console.log("\nNothing written. Run again with --apply to credit these and switch the worker on.");
    }
  }
} finally {
  await closeDb();
}
