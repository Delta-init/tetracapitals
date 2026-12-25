/**
 * Sales-close commission (functions/salesCloseCommission.ts, the user, 2026-12-25), on made-up staff in a throwaway mongod
 * and a stand-in for Root's GET /service/sales-close-payments:
 *   - a mentor's meeting: the mentor 2%, their team's Chief 1%; a Chief's own meeting: their 1%, no meeting commission;
 *     nobody's (or somebody who is not a mentor here): 1% shared by the active Dubai Chiefs — not Bangalore's, not one
 *     switched off; the course's loyalty rows on top, a bundle's split between its courses;
 *   - nothing before December, nothing for a sale not counted yet; a dry run writes nothing; the worker is off until the
 *     backfill switches it on; twice credits nothing twice;
 *   - someone stopped, or whose month is released, is left out and said;
 *   - a reversed sale takes back what is not paid out and keeps (marks) what is; counted again, nobody is paid twice;
 *   - Meetings done's Meeting commission tab lists them with their CRM, the Chief's rows to the Chief, as one may see;
 *   - finance's CS commission feed says who held the meeting (or "No meeting", or a Chief's own);
 *   - --undo takes back what is not paid out and switches the worker off; Root refusing is an error, nothing written.
 * Run through ./test-sales-close-commission.sh. Refuses anything but a scratch database on 127.0.0.1.
 */
import http from "node:http";
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) {
  console.error(`Refusing to run: needs a scratch e2e database on 127.0.0.1, got ${uri} / ${dbName}`);
  process.exit(1);
}
let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); }
  else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (s: string) => console.log(`\n\x1b[1m${s}\x1b[0m`);
const show = (v: unknown) => String(JSON.stringify(v)).slice(0, 700);
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

/* The stand-in for Root: the payments below, behind the shared secret. */
const SECRET = process.env.ROOT_ERP_SECRET ?? "";
let payments: any[] = [];
let rootDown = false;
const asked: string[] = [];
const root = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  asked.push(url.search);
  const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (url.pathname !== "/api/v1/service/sales-close-payments") return send(404, { success: false, message: "Route not found" });
  if (req.headers["x-portal-secret"] !== SECRET) return send(401, { success: false, message: "Bad secret" });
  if (rootDown) return send(500, { success: false, message: "Root broke" });
  const from = Date.parse(url.searchParams.get("from") ?? ""), to = Date.parse(url.searchParams.get("to") ?? "");
  send(200, { success: true, data: { payments: payments.filter((p) => Date.parse(p.paidAt) >= from && Date.parse(p.paidAt) < to), errors: [] } });
});
await new Promise<void>((ok) => root.listen(Number(process.env.E2E_ROOT_PORT), "127.0.0.1", ok));

const client = await new MongoClient(uri).connect();
const db = client.db(dbName);
for (const c of await db.listCollections().toArray()) await db.collection(c.name).deleteMany({});

const u = (name: string, app_role: string, up?: ObjectId, extra: Record<string, unknown> = {}) =>
  ({ _id: new ObjectId(), full_name: name, email: `${name.toLowerCase().replace(/ /g, ".")}@e2e.test`, app_role, status: "active", up_head_id: up ? String(up) : "", created_date: `2026-01-0${Math.floor(Math.random() * 9) + 1}`, ...extra });
const chiefA = u("Chief A", "chief_mentor"), chiefB = u("Chief B", "chief_mentor"), chiefC = u("Chief C", "chief_mentor"), chiefD = u("Chief D", "chief_mentor");
const chiefBlr = u("Chief Blr", "chief_mentor", undefined, { team_location: "bangalore" });
const chiefOff = u("Chief Off", "chief_mentor", undefined, { status: "inactive" });
const senior = u("Senior A", "senior_mentor", chiefA._id), junior = u("Junior A", "junior_mentor", senior._id);
const tony = u("Tony", "senior_mentor", chiefB._id);
const csm = u("Manager", "cs_manager"), admin = u("Admin", "super_admin"), cs = u("Cee Ess", "cs", senior._id);
await db.collection("users").insertMany([chiefA, chiefB, chiefC, chiefD, chiefBlr, chiefOff, senior, junior, tony, csm, admin, cs] as any[]);
const stu = { _id: new ObjectId(), full_name: "Mona Student", student_code: "STU-0101", email: "mona@e2e.test" };
await db.collection("students").insertOne(stu as any);
await db.collection("loyalty_commission_rules").insertMany([
  { course: "MSNR", course_key: "MSNR", recipient_id: String(tony._id), recipient_name: "Tony", percentage: 1, active: true },
  { course: "DSLP", course_key: "DSLP", recipient_id: String(tony._id), recipient_name: "Tony", percentage: 0.5, active: true },
] as any[]);

const pay = (key: string, o: Partial<any>) => ({
  key: `delta:${key}`, crm: "delta", crmName: "Sales CRM", saleId: key, state: "counted", student: "Mona Student", studentEmail: "mona@e2e.test",
  invoiceNumber: `IN-${key}`, course: "MSNR", codes: ["MSNR"], paidAt: "2026-12-05T08:00:00.000Z", aed: 3670, inr: false, meeting: null, ...o,
});
const meet = (who: any) => ({ email: who.email.toUpperCase(), name: who.full_name, at: "2026-12-01T08:00:00.000Z", title: "Intro call" });
payments = [
  pay("p1", { meeting: meet(senior) }),                                                     // $1,000: Senior 2%, Chief A 1%, Tony 1%
  pay("p2", { course: "DSLP PRO", codes: ["DSLP"], aed: 7340 }),                            // $2,000, no meeting: A–D 0.25% each, Tony 0.5%
  pay("p3", { course: "DQMP", codes: ["DQMP"], meeting: meet(chiefB) }),                    // Chief B's own meeting: 1%, no mentor credit
  pay("p4", { course: "MSNR + DSLP", codes: ["MSNR", "DSLP"], aed: 7340, meeting: meet(junior) }), // Junior 2%, Chief A 1%; Tony 1% of half + 0.5% of half
  pay("p5", { state: "progress" }),                                                         // not counted yet
  pay("p6", { paidAt: "2026-11-25T08:00:00.000Z" }),                                        // November: before it starts
  pay("p7", { course: "DGMP", codes: ["DGMP"], meeting: { email: "stranger@e2e.test", name: "Stranger", at: null, title: "" } }), // not a mentor here
];

const { connectDb, closeDb, col } = await import("../db");
const sc = await import("../functions/salesCloseCommission");
const { getMeetingCommissions } = await import("../functions/meetingCommissions");
const { handleFinanceCsCommission } = await import("../finance/csCommission");
await connectDb();
const credits = async (q: Record<string, unknown> = {}) => (await col("commission_credits").find({ sales_close: true, ...q }).toArray()) as any[];
const of = (list: any[], key: string) => list.filter((c) => c.sales_close_key === `delta:${key}`).map((c) => `${c.recipient_name}:${c.position}:${c.percentage}:${Math.round(c.commission_usd * 100) / 100}`).sort();
const DEC = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2027-01-01T00:00:00Z") };

step("A dry run");
let s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: false });
check("Root asked from December 1st (Dubai), not before", asked.length === 1 && asked[0].includes(encodeURIComponent("2026-11-30T20:00:00.000Z")), show(asked));
check("5 payments would credit (p1–p4, p7); p5 waits; p6 is November", s.credited === 5 && s.waiting === 1 && s.rows.length === 5 && !s.rows.some((r) => r.key.endsWith("p6")), show(s.rows.map((r) => [r.key, r.action])));
check("…and nothing is written, the worker still off", (await credits()).length === 0 && (await col("sales_close_payments").countDocuments({})) === 0 && !(await sc.isOn()));

step("Crediting (--apply)");
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
await sc.switchOn("e2e");
let all = await credits();
check("a mentor's meeting: the mentor 2%, their team's Chief 1%, Tony's MSNR 1% — of $1,000", JSON.stringify(of(all, "p1")) === JSON.stringify(["Chief A:Chief Mentor:1:10", "Senior A:Meeting mentor:2:20", "Tony:Loyalty:1:10"]), show(of(all, "p1")));
check("no meeting: 0.25% to each active Dubai Chief (not Bangalore's, not the switched-off one), Tony's DSLP 0.5% — of $2,000",
  JSON.stringify(of(all, "p2")) === JSON.stringify(["Chief A:Chief Mentor:0.25:5", "Chief B:Chief Mentor:0.25:5", "Chief C:Chief Mentor:0.25:5", "Chief D:Chief Mentor:0.25:5", "Tony:Loyalty:0.5:10"]), show(of(all, "p2")));
check("a Chief's own meeting: their 1%, no meeting commission", JSON.stringify(of(all, "p3")) === JSON.stringify(["Chief B:Chief Mentor:1:10"]), show(of(all, "p3")));
check("a bundle: the Junior 2% and their team's Chief (A, two levels up) 1% on all of it; Tony 1% of the MSNR half, 0.5% of the DSLP half",
  JSON.stringify(of(all, "p4")) === JSON.stringify(["Chief A:Chief Mentor:1:20", "Junior A:Meeting mentor:2:40", "Tony:Loyalty:0.5:5", "Tony:Loyalty:1:10"]), show(of(all, "p4")));
check("somebody who is not a mentor here: no meeting commission, the Chiefs share 1%", of(all, "p7").length === 4 && of(all, "p7").every((x) => x.includes(":0.25:")), show(of(all, "p7")));
const one = all.find((c) => c.sales_close_key === "delta:p1" && c.position === "Meeting mentor");
check("each credit is a bonus credit dated the payment's day, with its CRM, student and invoice",
  one?.method === "bonus_with" && one?.requested_at === "2026-12-05T08:00:00.000Z" && one?.crm_name === "Sales CRM" && one?.student_id === String(stu._id) && one?.txn_id === "IN-p1"
  && one?.transaction_id === "crm:delta:p1" && one?.status === "accrued" && near(one?.paid_aed, 3670) && one?.meeting_held_by_id === String(senior._id), show(one));
check("the summary: 5 payments, 17 credits (3 + 5 + 1 + 4 + 4)", s.credited === 5 && s.credits === 17 && near(s.usd, 10 + 20 + 10 + 20 + 10 + 10 + 20 + 40 + 5 + 10 + 4 * 2.5), show({ credited: s.credited, credits: s.credits, usd: s.usd }));
check("the worker is switched on", await sc.isOn());

step("Twice credits nothing twice");
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
check("all five already credited; still 17 credits", s.credited === 0 && s.already === 5 && (await credits()).length === 17, show(s));
const [a1, a2] = await Promise.all([sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true }), sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true })]);
check("two runs at the same moment add nothing", a1.credited + a2.credited === 0 && (await credits()).length === 17);

step("Counted later; stopped; a released month");
payments.find((p) => p.key === "delta:p5").state = "counted";
await col("commission_stops").insertOne({ recipient_id: String(chiefD._id), stopped_at: new Date().toISOString(), resumed_at: null, by: "e2e", reason: "e2e" } as any);
await col("commission_period_approvals").insertOne({ kind: "bonus", period: "2026-12", recipient_id: String(chiefC._id), overall_status: "released" } as any);
payments.push(pay("p8", { course: "DSLP", codes: ["DSLP"], aed: 3670, paidAt: "2026-12-20T08:00:00.000Z" }));
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
all = await credits();
check("p5, counted now, is credited (no meeting) — in the same run, so without Chief C and D either", JSON.stringify(of(all, "p5")) === JSON.stringify(["Chief A:Chief Mentor:0.25:2.5", "Chief B:Chief Mentor:0.25:2.5", "Tony:Loyalty:1:10"]), show(of(all, "p5")));
check("p8: Chief D (stopped) and Chief C (December released) left out — their part goes to nobody", JSON.stringify(of(all, "p8")) === JSON.stringify(["Chief A:Chief Mentor:0.25:2.5", "Chief B:Chief Mentor:0.25:2.5", "Tony:Loyalty:0.5:5"]), show(of(all, "p8")));
const p8row = s.rows.find((r) => r.key === "delta:p8");
check("…and said: who, and why", (p8row?.left ?? []).some((l) => l.startsWith("Chief D") && l.includes("stopped")) && (p8row?.left ?? []).some((l) => l.startsWith("Chief C") && l.includes("2026-12 already released")), show(p8row));
await col("commission_stops").deleteMany({});
await col("commission_period_approvals").deleteMany({});

step("A reversed sale");
await col("commission_credits").updateOne({ sales_close_key: "delta:p1", position: "Chief Mentor" }, { $set: { status: "released" } });
payments.find((p) => p.key === "delta:p1").state = "reversed";
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
all = await credits();
const left = all.filter((c) => c.sales_close_key === "delta:p1");
check("what is not paid out is removed (the Senior's, Tony's); the released Chief's is kept and marked", left.length === 1 && left[0].recipient_name === "Chief A" && !!left[0].tx_reversed_at, show(left));
check("the summary says so", s.reversed === 1 && s.removed === 2 && s.kept === 1, show(s));
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
check("a second run takes back nothing more", s.reversed === 0);
payments.find((p) => p.key === "delta:p1").state = "counted";
s = await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true });
all = await credits();
check("counted again: the Senior and Tony credited again, the Chief not paid twice", JSON.stringify(of(all, "p1")) === JSON.stringify(["Chief A:Chief Mentor:1:10", "Senior A:Meeting mentor:2:20", "Tony:Loyalty:1:10"]) && s.credited === 1, show(of(all, "p1")));

step("Meetings done's Meeting commission tab");
const as = (x: any) => ({ id: String(x._id), email: x.email, full_name: x.full_name, app_role: x.app_role }) as any;
const tab = async (who: any, body: Record<string, unknown> = {}) => {
  const res = await getMeetingCommissions(new Request("http://e2e/x", { method: "POST", body: JSON.stringify({ from: "2026-12-01", to: "2026-12-31", ...body }) }), as(who));
  return { status: res.status, body: (await res.json()) as any };
};
let t = await tab(senior);
check("the Senior: their own sales-close meeting, tagged Sales CRM, the meeting named on the close", t.status === 200 && t.body.rows.length === 1 && t.body.rows[0].sales_close?.crm_name === "Sales CRM"
  && t.body.rows[0].meeting?.how === "crm" && t.body.rows[0].course === "MSNR" && near(t.body.rows[0].paid_aed, 3670) && t.body.rows[0].commission_aed === 73.4 && t.body.rows[0].student.code === "STU-0101", show(t.body.rows));
t = await tab(chiefA);
const posA = t.body.rows.map((r: any) => `${r.mentor.name}:${r.position}`).sort();
check("Chief A: their team's mentors' and their own six Chief rows (p1, p2, p4, p5, p7, p8) — never loyalty", posA.includes("Senior A:Meeting mentor") && posA.includes("Junior A:Meeting mentor") && posA.filter((x: string) => x === "Chief A:Chief Mentor").length === 6
  && !t.body.rows.some((r: any) => r.mentor.name === "Tony"), show(posA));
const shared = t.body.rows.find((r: any) => r.position === "Chief Mentor" && r.sales_close?.no_meeting);
check("…a shared Chief row says no meeting was held", !!shared && shared.meeting === null && shared.pct === 0.25, show(shared));
t = await tab(chiefB);
check("Chief B: their own meeting's 1% and their shares; not Chief A's team", t.body.rows.some((r: any) => r.position === "Chief Mentor" && r.pct === 1 && r.meeting?.how === "crm") && !t.body.rows.some((r: any) => r.mentor.name === "Senior A"), show(t.body.rows.map((r: any) => r.mentor.name)));
t = await tab(cs);
check("a CS: refused, as before", t.status === 403);

step("Finance's CS commission feed: who held the meeting");
const feed = async () => {
  const res = await handleFinanceCsCommission(new Request("http://e2e/api/v1/integrations/finance/cs-commission", { method: "POST", headers: { "x-finance-secret": process.env.FINANCE_S2S_SECRET ?? "" }, body: JSON.stringify({ kind: "bonus", period: "2026-12" }) }));
  return (await res.json()) as any;
};
const f = await feed();
const person = (name: string) => (f.data?.people ?? f.people ?? []).find((p: any) => p.name === name);
const seniorLine = person("Senior A")?.credits?.find((c: any) => c.funding_id === "crm:delta:p1");
check("the Senior's line: Meeting done by Senior A, 2%", seniorLine?.meeting?.name === "Senior A" && seniorLine?.meeting?.percentage === 2 && seniorLine?.initiator === "Sales CRM close", show(seniorLine));
const noMeet = person("Chief C")?.credits?.find((c: any) => c.funding_id === "crm:delta:p2");
check("a shared Chief line: No meeting", noMeet?.meeting?.none === true, show(noMeet));
const own = person("Chief B")?.credits?.find((c: any) => c.funding_id === "crm:delta:p3");
check("Chief B's own meeting: named, marked Chief, their 1%", own?.meeting?.name === "Chief B" && own?.meeting?.chief === true && own?.meeting?.chief_percentage === 1, show(own));

step("Undo (--undo)");
const before = await credits();
const dry = await sc.undoSalesCloseCommission(false);
check("a dry run says what it would remove, and keeps everything", dry.removed === before.filter((c) => c.status === "accrued").length && dry.kept === 1 && (await credits()).length === before.length, show(dry));
const undone = await sc.undoSalesCloseCommission(true);
const after = await credits();
check("--apply: every credit not paid out removed; the released one kept; the worker off", after.length === 1 && after[0].status === "released" && !(await sc.isOn()) && undone.removed === before.length - 1, show({ undone, after: after.length }));
check("…its claim kept, so it is not credited again; the others cleared", (await col("sales_close_payments").countDocuments({})) === 1);

step("Root refusing");
rootDown = true;
let threw = "";
try { await sc.syncSalesCloseCommission(DEC.from, DEC.to, { apply: true }); } catch (err) { threw = String((err as Error).message); }
check("an error, and nothing written", threw.includes("Root broke") && (await credits()).length === 1, threw);

console.log(`\n${pass}/${pass + fail} checks passed`);
root.close();
await closeDb();
await client.close();
process.exit(fail ? 1 : 0);
