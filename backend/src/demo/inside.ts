import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { jwtVerify } from "jose";
import { cors, error } from "../lib/response";
import { isDemoChild } from "./child";

/*
 * The demo inside this server (the user, 2026-12-23: "Use the real apps with demo data, as super admin … but demo
 * data only"). A Demo person in Root opens this portal and gets the real app, signed in as Super Admin, on made-up
 * data. Same address, same website, nothing to set up.
 *
 * How: a second copy of this server, started here the first time a demo person opens it and stopped when nobody has
 * used it for a while. It listens on this machine alone, on a MongoDB of its own that is filled with invented people
 * at each start and thrown away with it. It is given only what demoEnv builds — no live database, no key, no other
 * system's address — and cannot connect to anything outside this machine (demo/child.ts). Everything under
 * /api/in-demo is handed to it whole; nothing else ever is.
 *
 * Who gets in: a pass Root's demo signs for one opening, with a key made from the secret Root and this server already
 * share. The live sign-in does not take that pass, and the demo does not take a live sign-in.
 *
 * DEMO_INSIDE=off switches it off.
 */
type Env = Record<string, string | undefined>;

export const DEMO_PREFIX = "/api/in-demo";
const MONGO_VERSION = "8.0.4";
const IDLE_MS = 30 * 60_000, DAY_MS = 86_400_000;
/** How long one request waits for the demo to start before the page is told to ask again — under Bun.serve's own 10 s. */
const HOLD_MS = 7_000;

const derive = (secret: string, what: string) => createHmac("sha256", secret).update(what).digest("hex");
/** What Root and this server prove themselves to each other with (Root's COMMISSION_SSO_SECRET). */
const sharedSecret = (e: Env): string => (e.ROOT_ERP_SECRET ?? "").trim();
/** Root's demo makes the same key from its copy of the secret (root-sales-crm, lib/demoApps.ts). */
export const launchKey = (e: Env = process.env): string => derive(sharedSecret(e), "root demo launch");
const accessKey = (e: Env) => derive(e.JWT_SECRET ?? sharedSecret(e), "demo inside: access");

export const demoAvailable = (e: Env = process.env): boolean =>
  !isDemoChild() && !!sharedSecret(e) && (e.DEMO_INSIDE ?? "").trim().toLowerCase() !== "off";

/** Everything the demo's process is given, and nothing else is. */
export function demoEnv(port: number, dbPort: number, e: Env = process.env): Record<string, string> {
  // Nobody listens there: where a system's address has a default in the code, this stands in its place.
  const nowhere = "http://127.0.0.1:9";
  const out: Record<string, string> = {
    DEMO_CHILD: "on", NODE_ENV: "production", PORT: String(port), CORS_ORIGIN: e.CORS_ORIGIN ?? "*",
    PUBLIC_BASE_URL: `${(e.PUBLIC_BASE_URL ?? "http://localhost:4000").replace(/\/+$/, "")}${DEMO_PREFIX}`,
    MONGO_URI: `mongodb://127.0.0.1:${dbPort}`, MONGO_DB: "demo-cs",
    JWT_SECRET: accessKey(e), JWT_EXPIRES_IN: "12h", DEMO_LAUNCH_KEY: launchKey(e), WHATSAPP: "off",
    TABBY_API_URL: nowhere, ABZER_BASE_URL: nowhere,
    HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, http_proxy: nowhere, https_proxy: nowhere,
  };
  for (const k of ["PATH", "HOME", "TMPDIR", "TZ"]) if (e[k]) out[k] = e[k]!;
  return out;
}

// ─── Its database ─────────────────────────────────────────────────────────────

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer(); s.once("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
});
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref(); });
const answers = (port: number) => new Promise<boolean>((resolve) => {
  const s = connect({ host: "127.0.0.1", port, timeout: 1000 });
  s.once("connect", () => { s.destroy(); resolve(true); });
  for (const ev of ["error", "timeout"]) s.once(ev, () => { s.destroy(); resolve(false); });
});

/** The machine's own mongod, else MongoDB's, fetched once and kept in ~/.cache/mongodb-binaries. */
async function mongod(): Promise<string> {
  for (const folder of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try { accessSync(join(folder, "mongod"), constants.X_OK); return join(folder, "mongod"); } catch { /* not there */ }
  }
  const { MongoBinary } = await import("mongodb-memory-server-core");
  return MongoBinary.getPath({ version: MONGO_VERSION, downloadDir: join(homedir(), ".cache", "mongodb-binaries") });
}

/*
 * mongod runs under a small shell that stops it when the line to this server closes — however this server ends,
 * killed outright included — clears its folder away, and ends when the program does.
 */
const KEEPER = 'exec 3<&0; "$@" </dev/null 3<&- & p=$!; (cat <&3 >/dev/null; kill "$p" 2>/dev/null) & wait "$p"; rm -rf "$DEMO_DB_DIR"';

async function startDatabase(port: number): Promise<{ dir: string; ended: Promise<void>; stop: () => void }> {
  const program = await mongod(), dir = mkdtempSync(join(tmpdir(), "demo-cs-db-"));
  const keeper = spawn("/bin/sh", ["-c", KEEPER, "sh", program, "--dbpath", dir, "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket", "--wiredTigerCacheSizeGB", "0.25", "--setParameter", "diagnosticDataCollectionEnabled=false", "--quiet"],
    { stdio: ["pipe", "ignore", "inherit"], env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DEMO_DB_DIR: dir } });
  keeper.stdin!.on("error", () => undefined);
  let over = false;
  const ended = new Promise<void>((r) => {
    const done = () => { over = true; try { rmSync(dir, { recursive: true, force: true }); } catch { /* the system's own cleaning takes it */ } r(); };
    keeper.once("exit", done); keeper.once("error", done);
  });
  const stop = () => { keeper.stdin!.end(); };
  for (let i = 0; i < 120 && !over; i++) { if (await answers(port)) return { dir, ended, stop }; await wait(250); }
  stop();
  throw new Error("its database program did not start");
}

// ─── Starting and stopping it ─────────────────────────────────────────────────

let entry = "", port = 0, child: ChildProcess | null = null, starting: Promise<void> | null = null, failedAt = 0, lastUsed = 0, builtAt = 0;

/** Said once, by index.ts: the file this server was started from. */
export function demoEntry(file: string): void { entry = file; }

async function start(): Promise<void> {
  const [api, dbPort] = [await freePort(), await freePort()];
  const db = await startDatabase(dbPort);
  try {
    // An empty folder of its own and no .env read: the live settings cannot reach it that way either. Beside its
    // database, so what visitors upload is cleared away with it.
    const cwd = mkdtempSync(join(db.dir, "run-"));
    const me = spawn(process.execPath, ["--env-file=/dev/null", entry], { cwd, env: demoEnv(api, dbPort), stdio: ["pipe", "ignore", "inherit"] });
    me.stdin!.on("error", () => undefined);
    let gone = false;
    const over = () => { if (gone) return; gone = true; if (child === me) child = null; db.stop(); };
    me.once("exit", over); me.once("error", over);
    void db.ended.then(() => me.kill());
    for (let i = 0; i < 180 && !gone; i++) {
      if (await fetch(`http://127.0.0.1:${api}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false)) {
        child = me; port = api; builtAt = lastUsed = Date.now();
        console.log("Demo: started inside this server — made-up data only");
        return;
      }
      await wait(250);
    }
    me.kill();
    throw new Error("it did not start");
  } catch (err) { db.stop(); throw err; }
}

/** Running, or started now — one start however many ask, and a failed one is not tried again for half a minute. */
function ensure(): Promise<void> {
  if (child) return Promise.resolve();
  if (starting) return starting;
  if (Date.now() - failedAt < 30_000) return Promise.reject(new Error("it could not be started"));
  starting = start().catch((err: Error) => { failedAt = Date.now(); console.error(`Demo: ${err.message}`); throw err; }).finally(() => { starting = null; });
  return starting;
}

export function stopDemo(): void { child?.kill(); child = null; }
process.once("exit", () => child?.kill());
setInterval(() => {
  const idle = Date.now() - lastUsed;
  // Nobody there; or yesterday's data and a quiet moment — the next visit gets today's.
  if (child && (idle > IDLE_MS || (idle > 5 * 60_000 && Date.now() - builtAt > DAY_MS / 2))) { console.log("Demo: stopped, nobody is using it"); stopDemo(); }
}, 60_000).unref();

// ─── The door ─────────────────────────────────────────────────────────────────

/** A pass from Root's demo, or a sign-in the demo itself gave: only those may start it. */
async function mayStart(req: Request): Promise<boolean> {
  const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return false;
  for (const k of [launchKey(), accessKey(process.env)]) {
    if (await jwtVerify(token, new TextEncoder().encode(k), { algorithms: ["HS256"] }).then(() => true, () => false)) return true;
  }
  return false;
}

/** An address as the router should read it: %-codes undone, doubled slashes made one. */
export const plainPath = (path: string): string => { let p = path; try { p = decodeURIComponent(path); } catch { /* read as it is */ } return p.replace(/\/{2,}/g, "/"); };

/** What a page asks by itself while it sits open: it neither starts the demo nor keeps it going. */
const POLLED = /^\/api\/(public\/|functions\/(getNavCounts|getLmsSupportTicketCount|getLmsEnrolmentRequestCount|getPaymentVerifyCount|getLiveNotJoined|getMeetingRequestsWaiting|getMeetingStatusChecks|getPendingMeetingOutcomes|getWhatsAppUnread)$)/;
/** …and the sidebar's and the bell's lists. A page asks who is signed in before any of them. */
const LISTS = /^GET \/api\/entities\/(Notification|FundingTransaction|StudentRequest|Ticket|RetentionAssignment)$|^POST \/api\/entities\/Notification\/filter$/;
/** Other systems' ways in, the links in emails, and signing in with a password: none of them has anything to do with a demo. */
const NOT_HERE = /^\/api\/(v1|auth\/(login|register)|reminders\/open|programs\/confirm)(\/|$)/i;

/** Everything a demo person's app asks (/api/in-demo/…): handed to the demo as it is, and its answer handed back. */
export async function demoDoor(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = plainPath(url.pathname.slice(DEMO_PREFIX.length));
  if (!demoAvailable() || /(^|\/)\.\.?(\/|$)/.test(path) || !/^\/(api|uploads)\//.test(path) || NOT_HERE.test(path)) return error("Not found", 404);
  const background = POLLED.test(path) || LISTS.test(`${req.method} ${path}`);
  if (!child) {
    if (background) return error("The demo is asleep", 503);
    if (!(await mayStart(req))) return error("The demo has closed. Open it again from Root.", 401);
    try { await Promise.race([ensure(), wait(HOLD_MS)]); } catch { return error("The demo could not be started just now. Try again in a minute.", 503); }
    // The website asks again by itself when it sees this (frontend, api/base44Client.js).
    if (!child) return error("The demo is starting. Try again in a moment.", 503, { demo_starting: true });
  }
  const headers = new Headers(req.headers);
  for (const h of ["host", "origin", "cookie", "connection", "upgrade", "content-length", "accept-encoding"]) headers.delete(h);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  let up: Response;
  try {
    up = await fetch(`http://127.0.0.1:${port}${encodeURI(path).replace(/[?#]/g, encodeURIComponent)}${url.search}`, {
      method: req.method, headers, body, redirect: "manual", signal: AbortSignal.any([req.signal, AbortSignal.timeout(60_000)]),
    });
  } catch { return error("The demo did not answer. Try again in a minute.", 502); }
  // A sign-in that has run out, asking on from a page left open, does not keep it going.
  if (!background && up.status !== 401) lastUsed = Date.now();
  // Which pages may read the answer is this server's rule, not the demo's.
  const back = new Headers();
  up.headers.forEach((v, k) => { if (!/^(access-control-|connection$|keep-alive$|transfer-encoding$|content-encoding$)/.test(k)) back.set(k, v); });
  for (const [k, v] of Object.entries(cors())) back.set(k, v);
  return new Response(up.body, { status: up.status, headers: back });
}
