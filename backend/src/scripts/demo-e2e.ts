/**
 * The demo inside this server, end to end (src/demo). Run by test-demo.sh; scratch database only.
 *
 *   1 only a pass from Root's demo opens it, once, and it never opens the live server;
 *   2 every page's data loads as the demo's Super Admin, and none of it is the live database's;
 *   3 changes are kept in the demo and never reach the live database;
 *   4 the demo cannot connect to anything, is given no live setting, and goes when the live server goes.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { SignJWT, decodeJwt } from "jose";
import { MongoClient } from "mongodb";
import webpush from "web-push";
import { demoEnv, launchKey } from "../demo/inside";
import { DEMO_ADMIN, dayOf } from "../demo/people";

const uri = process.env.MONGO_URI ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+$/.test(uri) || process.env.MONGO_DB !== "cs_demo_e2e") { console.error("Refusing to run: not a scratch database"); process.exit(1); }
let failures = 0, checks = 0;
const check = (label: string, ok: unknown, detail = "") => { checks++; if (ok) console.log(`  ✓ ${label}`); else { failures++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const section = (s: string) => console.log(`\n${s}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MARK = "LIVE-ONLY-MARK";
// A trap on this machine: anything the demo manages to call is counted here.
let trapped = 0;
const trap = createServer((_q, s) => { trapped++; s.end("{}"); });
await new Promise<void>((r) => trap.listen(0, "127.0.0.1", r));
const trapUrl = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
const PORT = Number(process.env.E2E_API_PORT ?? 5461), LIVE = `http://127.0.0.1:${PORT}`, DEMO = `${LIVE}/api/in-demo`;
const keys = webpush.generateVAPIDKeys();
const live: Record<string, string> = {
  PATH: process.env.PATH!, HOME: process.env.HOME!, TMPDIR: process.env.TMPDIR ?? "/tmp", NODE_ENV: "production", PORT: String(PORT), MONGO_URI: uri, MONGO_DB: "cs_demo_e2e", CORS_ORIGIN: "http://localhost:3461", PUBLIC_BASE_URL: LIVE,
  JWT_SECRET: `${MARK}-jwt`, ROOT_ERP_SECRET: `${MARK}-root`, ROOT_ERP_API_URL: trapUrl, FINANCE_API_URL: trapUrl, FINANCE_CLIENT_ID: MARK, FINANCE_INTEGRATION_SECRET: MARK, HRMS_API_URL: trapUrl, HRMS_CLIENT_ID: MARK, HRMS_INTEGRATION_SECRET: MARK, LMS_API_URL: trapUrl, LMS_SERVICE_SECRET: MARK, LMS_REMOTE_ORG_ID: MARK,
  THREECX_URL: trapUrl, THREECX_CLIENT_ID: MARK, THREECX_CLIENT_SECRET: MARK, SMTP_HOST: "127.0.0.1", SMTP_USER: MARK, SMTP_PASS: MARK, TABBY_API_URL: trapUrl, TABBY_SECRET_KEY: MARK, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
  // The live server's own workers stay out of this.
  WHATSAPP: "off", FOLLOWUP_REMINDERS: "off", ONBOARDING_ALERTS: "off", LMS_ENROLMENT_SYNC: "off", LMS_ACTIVITY: "off", LMS_CS_SYNC: "off", COURSE_LMS_SYNC: "off", MERGE_LMS_SYNC: "off", MENTOR_SCHEDULE_ALERTS: "off", MEETING_REQUEST_REMINDERS: "off", MEETING_STATUS_CHECKS: "off", PAYMENT_VERIFY_REMINDERS: "off", LIVE_NOT_JOINED_PUSH: "off", PROGRAM_NOTICES: "off", REMINDERS: "off",
};

// ── The live database, with somebody and something of its own ──
const client = await MongoClient.connect(uri), db = client.db("cs_demo_e2e");
const liveUser = await db.collection("users").insertOne({ full_name: MARK, email: "live@real.example", app_role: "super_admin", password_hash: "x", status: "active", created_date: new Date().toISOString() });
await db.collection("students").insertOne({ full_name: MARK, email: "student@real.example", student_code: MARK, phone: "+971500000001", created_date: new Date().toISOString() });
/** Everything a person could have changed there, as it stands (the live server's own workers keep a few notes in app_settings). */
const standing = async () => {
  const out: Record<string, unknown> = {};
  for (const c of await db.listCollections().toArray()) if (c.name !== "app_settings" && c.name !== "sync_cursors") out[c.name] = await db.collection(c.name).find().sort({ _id: 1 }).toArray();
  return JSON.stringify(Object.entries(out).filter(([, v]) => (v as unknown[]).length).sort());
};

const folders = () => readdirSync(tmpdir()).filter((f) => /^demo-cs-/.test(f));
const before = new Set(folders());
let server: ChildProcess;
process.once("exit", () => server?.kill("SIGKILL"));
const boot = async (extra: Record<string, string> = {}) => {
  server = spawn(process.execPath, ["--no-env-file", "src/index.ts"], { env: { ...live, ...extra }, stdio: ["ignore", "ignore", process.env.SHOW ? "inherit" : "ignore"] });
  for (let i = 0; i < 100; i++) { if (await fetch(`${LIVE}/health`).then((r) => r.ok, () => false)) return; await wait(100); }
  throw new Error("the server did not start");
};
const kids = () => spawnSync("pgrep", ["-P", String(server.pid)]).stdout.toString().trim().split("\n").filter(Boolean);
const sign = (body: Record<string, unknown>, key: string, ttl = "5m") => new SignJWT(body).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(ttl).sign(new TextEncoder().encode(key));
const pass = (key = launchKey(live), over: Record<string, unknown> = {}) => sign({ aud: "portal-demo", jti: randomUUID(), ...over }, key);
const ask = async (url: string, o: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000), method: o.method ?? "GET", headers: { "content-type": "application/json", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers }, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) });
  const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, text, json, headers: r.headers };
};
/** As the site does: a start from cold may take longer than one request waits. */
const openWith = async (p: string) => { for (let i = 0; ; i++) { const r = await ask(`${DEMO}/api/auth/sso`, { method: "POST", token: p, body: { token: p } }); if (!r.json?.demo_starting || i > 12) return r; await wait(1000); } };
const fn = (name: string, token: string, body: unknown = {}) => ask(`${DEMO}/api/functions/${name}`, { method: "POST", token, body });

try {
  section("1 Who gets in");
  await boot();
  const start = await standing();
  check("nothing runs until somebody asks", kids().length === 0);
  check("no pass: refused", (await ask(`${DEMO}/api/entities/Student`)).status === 401);
  const forged = await pass("other");
  check("a pass signed with another key: refused", (await ask(`${DEMO}/api/auth/sso`, { method: "POST", token: forged, body: { token: forged } })).status === 401);
  const liveToken = await sign({ sub: String(liveUser.insertedId), email: "live@real.example", app_role: "super_admin", full_name: MARK }, live.JWT_SECRET!, "1h");
  check("the live sign-in used here is good on the live server", (await ask(`${LIVE}/api/auth/me`, { token: liveToken })).status === 200);
  check("a live sign-in does not start it", (await ask(`${DEMO}/api/entities/Student`, { token: liveToken })).status === 401);
  check("still nothing running", kids().length === 0);
  const p = await pass(), t0 = Date.now(), first = await openWith(p), token = first.json?.token as string;
  check(`a pass opens it (${((Date.now() - t0) / 1000).toFixed(1)} s from cold)`, first.status === 200 && token, `${first.status} ${first.text.slice(0, 200)}`);
  check("as the demo's Super Admin", first.json?.user?.id === DEMO_ADMIN.id && first.json?.user?.app_role === "super_admin");
  check("the sign-in says it is a demo's", (decodeJwt(token) as { demo?: boolean }).demo === true);
  check("the same pass a second time: refused", (await openWith(p)).status === 401);
  const odd = await pass(launchKey(live), { aud: "other" });
  check("a pass for something else: refused", (await openWith(odd)).status === 401);
  check("the live server refuses a demo sign-in", (await ask(`${LIVE}/api/auth/me`, { token })).status === 401);
  const onLive = await pass(), n = trapped, refused = await ask(`${LIVE}/api/auth/sso`, { method: "POST", body: { token: onLive } });
  check("the live server refuses a demo pass", refused.status !== 200 && !refused.json?.token, String(refused.status)); trapped = n;
  check("the demo refuses a live sign-in", (await ask(`${DEMO}/api/entities/Student`, { token: liveToken })).status === 401);
  for (const x of ["api/v1/service/users", "api/v1/integrations/finance/students", "api//v1/service/users", "api/%761/service/users", "api/auth/login", "api/auth/register", "api/reminders/open/aaaaaaaaaaaaaaaaaaaa", "api/programs/confirm/aaaaaaaaaaaaaaaaaaaa", "health", "api/in-demo/api/auth/me"])
    check(`/${x} is not there`, (await ask(`${DEMO}/${x}`, { token, method: /auth|v1/.test(x) ? "POST" : "GET", body: /auth|v1/.test(x) ? {} : undefined })).status === 404);

  section("2 What it shows");
  const list = async (e: string) => (await ask(`${DEMO}/api/entities/${e}?limit=1000`, { token })).json as any[];
  const students = await list("Student"), staff = await list("User"), funding = await list("FundingTransaction");
  const student = students?.[3]?.id, cs = staff?.find((u) => u.app_role === "cs")?.id;
  check(`students, staff and requests are there (${students?.length}, ${staff?.length}, ${funding?.length})`, students?.length > 100 && staff?.length > 25 && funding?.length > 200);
  const today = dayOf(), month = today.slice(0, 7), from = dayOf(60);
  const body = { studentId: student, student_id: student, id: student, ids: [student], studentIds: [student], from, to: today, startDate: from, endDate: today, month, period: "month", q: "ma", query: "ma", search: "", mentorId: cs, userId: cs, page: 1, email: staff?.find((u) => u.app_role === "senior_mentor")?.email, kind: "classes", channel: "email" };
  // Every address that only reads: the entities' lists and single records, and the functions named for reading.
  const { ENTITIES } = await import("../entities/registry");
  const functions = ((await ask(`${DEMO}/api/functions`, { token })).json?.functions ?? []) as string[];
  const reads = functions.filter((f) => /^(get|list|find|search|preview|check)/.test(f));
  // What a page has in hand when it asks these: the class, the chat, the invoice it opens.
  const get = async (f: string, b: unknown = {}) => (await fn(f, token, b)).json, senior = staff.find((u) => u.app_role === "senior_mentor"), month60 = { from, to: today };
  const schedule = await get("getMentorSchedule", { from: `${dayOf(3)}T00:00:00Z`, to: `${dayOf(-3)}T00:00:00Z` }), aClass = schedule.mentors.flatMap((m: any) => m.classes)[0]?.id, aMeeting = schedule.mentors.flatMap((m: any) => m.meetings)[0]?.id;
  const ofDone = (await get("listMeetingRequests", { box: "to_decide", status: "all" })), request = (await get("getLmsEnrolmentRequests", { status: "all" }))?.requests?.[0], owner = staff.find((u) => u.app_role === "cs").id, chat = (await get("getWhatsAppChats", { ownerId: owner }))?.chats?.[0]?.chat;
  const mail = (await get("getMessageLogs", { channel: "email", source: "portal", ...month60 }))?.rows?.[0], upgrade = (await get("listCourseUpgrades"))?.rows?.[0], call = (await get("listMt5Calls", { tab: "done" }))?.calls?.find((c: any) => c.status === "collected"), ledger = (await list("CommissionLedger"))?.[0]?.id, asMentor = { headers: { "x-impersonate-user-id": senior.id } };
  const asked: Record<string, () => ReturnType<typeof ask>> = {
    getMentorClass: () => fn("getMentorClass", token, { classId: aClass }), getMentorMeeting: () => fn("getMentorMeeting", token, { meetingId: aMeeting }), getMeetingRequestReview: () => fn("getMeetingRequestReview", token, { id: (ofDone?.requests ?? ofDone?.rows)?.[0]?.id }),
    getLmsEnrolmentRequest: () => fn("getLmsEnrolmentRequest", token, { userId: request?.userId ?? request?.id, email: request?.email }), getWhatsAppMessages: () => fn("getWhatsAppMessages", token, { ownerId: owner, chat }), getMessageLogEmail: () => fn("getMessageLogEmail", token, { source: mail?.source ?? "portal", id: mail?.id, to: mail?.to }),
    getUpgradeLmsPlan: () => fn("getUpgradeLmsPlan", token, { upgradeId: upgrade?.id }), previewCourseLms: () => fn("previewCourseLms", token, { studentId: student, products: ["Market Structure"] }), getLedgerBreakdown: () => fn("getLedgerBreakdown", token, { ledgerId: ledger }), getInstructorReviewList: () => fn("getInstructorReviewList", token, { instructorId: senior.id }),
    getMt5CallBonus: () => fn("getMt5CallBonus", token, { callId: call?.id }), getStudentEmail: async () => { const own = (await get("getStudentEmails", { studentId: student }))?.emails?.[0]; return fn("getStudentEmail", token, { studentId: student, source: own?.source, id: own?.id }); },
    previewStudentMerge: () => fn("previewStudentMerge", token, { keepId: students[3].id, closeId: students[9].id, keep: students[3].id, close: students[9].id }), getMyKpis: () => ask(`${DEMO}/api/functions/getMyKpis`, { method: "POST", token, body: {}, ...asMentor }), getStudentWhatsApp: () => fn("getStudentWhatsApp", token, { studentId: student }),
  };
  const bad: string[] = [], empty: string[] = []; let loaded = 0, leaked = "";
  const todo: [string, () => ReturnType<typeof ask>][] = [
    ...Object.keys(ENTITIES).flatMap((e): [string, () => ReturnType<typeof ask>][] => [[`GET ${e}`, () => ask(`${DEMO}/api/entities/${e}?limit=50`, { token })], [`filter ${e}`, () => ask(`${DEMO}/api/entities/${e}/filter`, { method: "POST", token, body: { query: {}, limit: 5 } })], [`GET ${e}/:id`, async () => { const one = (await list(e))?.[0]?.id; return one ? ask(`${DEMO}/api/entities/${e}/${one}`, { token }) : ask(`${DEMO}/api/entities/${e}`, { token }); }]]),
    ...reads.map((f): [string, () => ReturnType<typeof ask>] => [f, asked[f] ?? (() => fn(f, token, body))]),
    ...["me", "cs-tv?location=dubai", "cs-tv?location=bangalore", "mentor-tv"].map((x): [string, () => ReturnType<typeof ask>] => [x, () => ask(`${DEMO}/api/${x === "me" ? "auth" : "public"}/${x}`, { token })]),
  ];
  const total = todo.length;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let x = todo.shift(); x; x = todo.shift()) {
      const [name, go] = x, r = await go().catch((e: Error) => ({ status: 599, text: e.message, json: null as any }));
      if (r.text.includes(MARK)) leaked = name;
      if (r.status < 300) { loaded++; if (/^(\[\]|\{\})$/.test(r.text) || (process.env.SHOW && /available":false|configured":false|"rows":\[\]|"total":0/.test(r.text))) empty.push(`${name}: ${r.text.slice(0, 150)}`); }
      else bad.push(`${r.status} ${name} ${(r.json?.error ?? r.json?.message ?? r.text).toString().slice(0, 140)}`);
    }
  }));
  check(`${loaded} of ${total} addresses answer with data (${Object.keys(ENTITIES).length} lists, ${reads.length} reading functions)`, loaded > total * 0.8);
  check("none of it is from the live database", !leaked, leaked);
  if (bad.length) console.log(bad.sort().map((b) => `      ${b}`).join("\n"));
  if (empty.length) console.log(`      empty:\n${empty.sort().map((b) => `      · ${b}`).join("\n")}`);
  check("nothing breaks or hangs", !bad.some((b) => /^(500|502|503|599)/.test(b)));
  const tv = (await ask(`${DEMO}/api/public/cs-tv?location=dubai`)).json;
  const overdue = (await get("getFollowups")).followups.filter((f: any) => f.followup_status === "OVERDUE");
  check("overdue follow-ups all have a CS (that page breaks on one without)", overdue.length > 0 && overdue.every((f: any) => f.mentor_id));
  check("the TV board has today's and this month's payments", tv?.totals?.today_aed > 0 && tv?.recent?.length > 0, JSON.stringify(tv?.totals));
  const approvals = (await fn("getBonusApprovals", token)).json;
  check("requests wait at the MT5 desk and with finance", approvals?.counts?.pending > 0 && approvals?.counts?.with_finance > 0, JSON.stringify(approvals?.counts));
  const cors = await ask(`${DEMO}/api/auth/me`, { token, headers: { origin: "http://localhost:3461" } });
  check("the site's own address may read the answers, once said", cors.headers.get("access-control-allow-origin") === "http://localhost:3461", String(cors.headers.get("access-control-allow-origin")));

  section("3 What it changes");
  const made = await ask(`${DEMO}/api/entities/Student`, { method: "POST", token, body: { full_name: "Added In Demo", email: "added@student-demo.example", phone: "+9715099999999", student_code: "STU-DEMO" } });
  check("a student can be added", made.status < 300, `${made.status} ${made.text.slice(0, 200)}`);
  check("and is there afterwards", (await list("Student")).some((s) => s.full_name === "Added In Demo"));
  const waiting = funding.find((x) => x.status === "PENDING" && x.type === "DEPOSIT" && !x.finance_approval && !x.returned);
  const ok = await ask(`${DEMO}/api/entities/FundingTransaction/${waiting?.id}`, { method: "PATCH", token, body: { status: "APPROVED", transaction_id: "DEMO-CHECK-1" } });
  check("a deposit can be approved", ok.status === 200 && ok.json?.status === "APPROVED", `${ok.status} ${ok.text.slice(0, 200)}`);
  const free = (await fn("getMentorSchedule", token, {})).json?.mentors?.[0], when = new Date(Date.now() + 40 * 86_400_000).toISOString();
  const booked = await fn("bookMentorMeeting", token, { mentorEmail: free?.email, title: "Demo check", kind: "student", category: "overview", scheduledStart: when, durationMins: 30, attendees: [{ name: "Someone", email: "someone@student-demo.example" }] });
  check("a meeting can be booked in the made-up LMS", booked.status === 200 && booked.json?.meeting?.id, `${booked.status} ${booked.text.slice(0, 200)}`);
  const kept = [
    await ask(`${DEMO}/api/entities/User/${DEMO_ADMIN.id}`, { method: "PATCH", token, body: { app_role: "cs" } }), await ask(`${DEMO}/api/entities/User/%36${DEMO_ADMIN.id.slice(1)}`, { method: "PATCH", token, body: { app_role: "cs" } }), await ask(`${DEMO}/api//entities/User/${DEMO_ADMIN.id}`, { method: "DELETE", token }),
    await ask(`${DEMO}/api/auth/change-password`, { method: "POST", token, body: {} }), await fn("updateUser", token, { userId: DEMO_ADMIN.id, updates: { status: "inactive" } }), await fn("resetUserPassword", token, { user_id: DEMO_ADMIN.id, new_password: "abcdefgh1" }), await fn("setUserStatus", token, { userId: DEMO_ADMIN.id, status: "inactive" }), await fn("wipeData", token),
  ];
  check("the demo's own account and its data cannot be taken away", kept.every((r) => r.status === 403), kept.map((r) => r.status).join(" "));
  check("nor by asking in a list", (await ask(`${DEMO}/api/entities/User/bulk`, { method: "POST", token, body: [{ id: DEMO_ADMIN.id, app_role: "cs" }] })) && (await ask(`${DEMO}/api/auth/me`, { token })).json?.app_role === "super_admin");
  const as = await ask(`${DEMO}/api/auth/me`, { token, headers: { "x-impersonate-user-id": cs } });
  check("View as works, on the demo's people", as.status === 200, `${as.status}`);
  check("the live database is exactly as it was", (await standing()) === start);

  section("4 What it can reach");
  check("nothing was called", trapped === 0, String(trapped));
  const given = demoEnv(1, 2, live);
  check("it is given no live setting", !JSON.stringify(given).includes(MARK) && !JSON.stringify(given).includes(trapUrl) && !JSON.stringify(given).includes(keys.privateKey));
  const probe = spawn(process.execPath, ["--no-env-file", "-e", `
    await import(${JSON.stringify(`${process.cwd()}/src/demo/child.ts`)});
    const out = [], t = ${JSON.stringify(trapUrl)}, port = Number(new URL(t).port), on = (e) => new Promise((r, j) => { e.once("error", j); for (const k of ["response", "connect", "secureConnect", "message", "spawn"]) e.once(k, r); });
    const http = (await import("http")).default, https = (await import("https")).default, net = (await import("net")).default, tls = (await import("tls")).default, http2 = (await import("http2")).default, dgram = (await import("dgram")).default, cp = (await import("child_process")).default, { request } = await import("http"), nodemailer = (await import("nodemailer")).default;
    const tries = { fetch: () => fetch(t), out: () => fetch("https://example.com"), bunfetch: () => Bun.fetch(t), http: () => on(http.get(t)), named: () => { const q = request(t); q.end(); return on(q); }, https: () => on(https.get("https://example.com")), net: () => on(net.connect(port, "127.0.0.1")), socket: () => on(new net.Socket().connect({ port, host: "127.0.0.1" })), tls: () => on(tls.connect(443, "example.com")), http2: () => on(http2.connect(t)),
      ws: () => new Promise((r, j) => { const w = new WebSocket(t.replace("http", "ws")); w.onopen = r; w.onerror = j; }), udp: () => new Promise((r, j) => dgram.createSocket("udp4").send("x", port, "127.0.0.1", (e) => (e ? j(e) : r()))), bunconnect: () => Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }), spawn: () => on(cp.spawn("curl", ["-m", "3", t])), bunspawn: () => Bun.spawn(["curl", "-m", "3", t]).exited, mail: () => nodemailer.createTransport({ host: "127.0.0.1", port, connectionTimeout: 3000, greetingTimeout: 3000 }).verify() };
    for (const [k, f] of Object.entries(tries)) out.push(k + "=" + (await Promise.race([Promise.resolve().then(f).then(() => "WENT", () => "refused"), new Promise((r) => setTimeout(r, 4000, "HUNG"))])));
    console.log(out.join(" ")); process.exit(0);`], { env: given, stdio: ["pipe", "pipe", "inherit"] });
  const said = await new Promise<string>((r) => { let out = ""; probe.stdout!.on("data", (d) => { out += d; }); probe.once("exit", () => r(out.trim())); setTimeout(() => probe.kill(), 45_000).unref(); });
  check(`every way of calling out is refused: ${said}`, said.split(" ").length === 16 && !/WENT|HUNG/.test(said) && trapped === 0);
  const wrong = spawnSync(process.execPath, ["--no-env-file", "src/index.ts"], { env: { ...given, MONGO_URI: uri, MONGO_DB: "cs_demo_e2e" }, timeout: 15_000 });
  check("given another database, it does not start", wrong.status !== 0 && wrong.status !== null, String(wrong.status));
  check("and the live database is still as it was", (await standing()) === start);

  const all = kids();
  check("it is running beside the server", all.length >= 2);
  server!.kill("SIGKILL"); await wait(4000);
  check("the server killed outright: the demo and its database go too", all.every((k) => spawnSync("kill", ["-0", k]).status !== 0));
  const left = folders().filter((f) => !before.has(f) && /^demo-cs-db-/.test(f)); check("its data is gone", left.length === 0, left.join(" "));
  await boot({ DEMO_INSIDE: "off" });
  const late = await pass();
  check("DEMO_INSIDE=off: not there", (await ask(`${DEMO}/api/auth/sso`, { method: "POST", token: late, body: { token: late } })).status === 404);
} catch (err) { failures++; console.error(err); } finally { server!.kill("SIGKILL"); trap.close(); await client.close(); }
console.log(`\n${checks - failures}/${checks} passed`);
process.exit(failures ? 1 : 0);
