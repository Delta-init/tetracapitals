/**
 * MT5 Desk commission (students/mt5DeskCommission.ts), on a scratch database:
 *   - a desk person marking a call "Got the account" earns a 2 AED commission credit (0.545 USD), on the bonus month;
 *   - once per student — a second collection for that student earns nothing more;
 *   - an admin marking a call earns none; someone whose counting finance stopped earns none;
 *   - finance's CS commission page lists it for the month, with no funding request behind it;
 *   - the Root MT5 Desk feed gives each desk person their count and AED.
 * Run: MONGO_URI=mongodb://127.0.0.1:<port> MONGO_DB=commission_mt5_desk_commission_e2e FINANCE_S2S_SECRET=… bun --no-env-file src/scripts/mt5-desk-commission-e2e.ts
 */
import { ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error(`Refusing: ${uri} / ${dbName}`); process.exit(1); }
const { connectDb, db } = await import("../db");
await connectDb();
const d = db();
await d.dropDatabase();
const { saveMt5Outcome } = await import("../students/mt5Calls");
const { handleFinanceCsCommission } = await import("../finance/csCommission");
const { mt5DeskOverview } = await import("../portal/mt5Desk");
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const j = (v: unknown) => JSON.stringify(v).slice(0, 400);

const mk = (full_name: string, app_role: string) => ({ _id: new ObjectId(), full_name, email: `${full_name.toLowerCase().replace(/\W/g, "")}@example.test`, app_role, status: "active", created_date: "2026-01-01T00:00:00Z" });
const deskA = mk("Desk A", "mt5_desk"), deskB = mk("Desk B", "broker_mt5_desk"), stopped = mk("Desk Stopped", "mt5_desk"), admin = mk("Admin", "super_admin"), cs = mk("CS One", "cs");
await d.collection("users").insertMany([deskA, deskB, stopped, admin, cs]);
await d.collection("commission_stops").insertOne({ recipient_id: String(stopped._id), stopped_at: "2026-12-01T00:00:00Z", stopped_by: "Finance", reason: "test", resumed_at: null });
// Signed in, a Broker Admin + MT5 Desk person is a broker admin with the desk role key (auth/middleware.ts).
const as = (u: any) => u.app_role === "broker_mt5_desk"
  ? { id: String(u._id), email: u.email, full_name: u.full_name, app_role: "broker_admin", role_key: "broker_mt5_desk" }
  : { id: String(u._id), email: u.email, full_name: u.full_name, app_role: u.app_role };
let n = 0;
const call = async (desk: any) => {
  const sid = new ObjectId();
  await d.collection("students").insertOne({ _id: sid, full_name: `Student ${++n}`, student_code: `STU-${n}`, email: `s${n}@example.test`, primary_mentor_id: String(cs._id), status: "ACTIVE" });
  const r = await d.collection("mt5_calls").insertOne({ student_id: String(sid), student_name: `Student ${n}`, student_code: `STU-${n}`, cs_id: String(cs._id), desk_id: String(desk._id), desk_name: desk.full_name, call_at: new Date().toISOString(), status: "booked", created_date: new Date().toISOString() });
  return { callId: String(r.insertedId), sid: String(sid) };
};
const collect = (u: any, callId: string, login: string) => saveMt5Outcome(as(u), { callId, outcome: "collected", login, server: "Miles", note: "" });
const creditsOf = (q: Record<string, unknown>) => d.collection("commission_credits").find({ mt5_desk: true, ...q }).toArray();

const c1 = await call(deskA);
await collect(deskA, c1.callId, "910001");
const k1: any[] = await creditsOf({ student_id: c1.sid });
check("a desk person collecting earns one 2 AED credit", k1.length === 1 && k1[0].recipient_id === String(deskA._id) && k1[0].commission_aed === 2, j(k1));
check("stored in USD at 3.67, accrued, on the bonus month", Math.abs(k1[0]?.commission_usd - 2 / 3.67) < 1e-4 && k1[0]?.status === "accrued" && k1[0]?.method === "bonus_without" && k1[0]?.position === "MT5 collected", j(k1[0]));

// The same student again (a second account, a new call): nothing more.
const again = await d.collection("mt5_calls").insertOne({ student_id: c1.sid, student_name: "Student 1", cs_id: String(cs._id), desk_id: String(deskB._id), desk_name: "Desk B", call_at: new Date().toISOString(), status: "booked", created_date: new Date().toISOString() });
await collect(deskB, String(again.insertedId), "910002");
check("once per student: a second collection earns nothing more", (await creditsOf({ student_id: c1.sid })).length === 1, j(await creditsOf({ student_id: c1.sid })));

const c2 = await call(deskB);
await collect(deskB, c2.callId, "910003");
check("a broker admin + MT5 Desk person earns it too", (await creditsOf({ recipient_id: String(deskB._id) })).length === 1);

const c3 = await call(deskA);
await collect(admin, c3.callId, "910004");
check("an admin marking a call earns none", (await creditsOf({ student_id: c3.sid })).length === 0);

const c4 = await call(stopped);
await collect(stopped, c4.callId, "910005");
check("someone whose counting finance stopped earns none", (await creditsOf({ student_id: c4.sid })).length === 0);
check("the calls are collected all the same", (await d.collection("mt5_calls").countDocuments({ status: "collected" })) === 5);

const period = new Date(Date.now()).toISOString().slice(0, 7);
const res = await handleFinanceCsCommission(new Request("http://x/finance/cs-commission", { method: "POST", headers: { "content-type": "application/json", "x-finance-secret": process.env.FINANCE_S2S_SECRET ?? "" }, body: JSON.stringify({ kind: "bonus", period }) }));
const body: any = await res.json();
const a = body?.data?.people?.find((p: any) => p.recipient_id === String(deskA._id));
check("finance's CS commission page lists it for the month (0.54 USD = 2 AED), no funding request", res.status === 200 && a?.total_usd === 0.54 && a?.credits?.[0]?.position === "MT5 collected" && a?.credits?.[0]?.funding_id === "", j(body?.data?.people ?? body));

const feed: any = await mt5DeskOverview({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() } as any);
const row = (u: any) => feed.rows.find((r: any) => r.id === String(u._id));
check("Root's MT5 Desk feed: count and AED per desk person", row(deskA)?.commission?.count === 1 && row(deskA)?.commission?.aed === 2 && row(deskB)?.commission?.aed === 2 && row(stopped)?.commission?.aed === 0, j(feed.rows.map((r: any) => [r.name, r.commission])));

await d.dropDatabase();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
