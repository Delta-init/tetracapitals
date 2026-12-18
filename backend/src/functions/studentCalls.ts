import { col } from "../db";
import { config } from "../config";
import { json, error, forbidden, notFound } from "../lib/response";
import { toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { isAdmin, visibleMentorIds, isStudentOf, studentsOf } from "../students/followups";
import { closedBy, seesClosedOnly, theirStudents } from "../students/closedBy";
import { threecxConfigured, threecxFetch, threecxJson, threecxPost } from "../lib/threecx";
import { csManagerReach, studentsOfIds } from "../lib/userLocation";
import { loadTeams } from "../students/teams";
import {
  CALLS, BACKFILL_DAYS, LINK_TTL_S, getCallSettings, syncCalls, syncExtensions, recordingPath, recordingSource, recordingCount,
  callLogPath, groupRows, parseCall, studentsByPhone, phoneKey,
} from "../students/calls";

const DAY_MS = 86_400_000;
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const who = (u: AuthUser) => u.full_name || u.email || "somebody";
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * A student's calls (their page's Calls section) — Follow-ups' rule: admin roles
 * and CS Managers all; a Chief Mentor calls with their people's students; the
 * Sales role the students they closed; anyone else their own students' (Common
 * ones too) — whoever took the call. Plus any call they took themselves.
 */
async function studentScopeFilter(user: AuthUser): Promise<Record<string, any> | null> {
  // A CS Manager: their own location's students (2026-10-14).
  const reach = await csManagerReach(user);
  if (reach) {
    const students = await col("students").find(studentsOfIds(reach.ids), { projection: { _id: 1 } }).toArray();
    return { $or: [{ student_id: { $in: students.map((s: any) => String(s._id)) } }, { user_id: user.id }] };
  }
  const visible = await visibleMentorIds(user);
  if (!visible) return null;
  const students = await col("students").find(await theirStudents(user, studentsOf(visible)), { projection: { _id: 1 } }).toArray();
  return { $or: [{ student_id: { $in: students.map((s: any) => String(s._id)) } }, { user_id: user.id }] };
}

/**
 * The Calls page goes by who took the call (the user, 2026-10-10): a CS only
 * their own calls, a Chief Mentor theirs and their team members', every CS
 * Manager and the admin roles everyone's. Calls nobody in the portal took
 * (missed, an extension matched to no one) only for those who see everyone.
 */
async function takenByIds(user: AuthUser): Promise<Set<string> | null> {
  const reach = await csManagerReach(user);
  if (reach) return new Set(reach.ids);
  return visibleMentorIds(user);
}

async function canSeeCall(user: AuthUser, call: any): Promise<boolean> {
  const takers = await takenByIds(user);
  if (!takers || (call.user_id && takers.has(String(call.user_id)))) return true;
  // Opened from a student's page: that student's calls, whoever took them.
  const visible = await visibleMentorIds(user);
  if (!visible || call.user_id === user.id) return true;
  const s: any = await col("students").findOne({ _id: toObjectId(String(call.student_id)) as any }, { projection: { primary_mentor_id: 1, common_cs: 1, closed_by: 1 } });
  if (!s) return false;
  return (await seesClosedOnly(user)) ? closedBy(s, user) : isStudentOf(s, visible);
}

/** Who a call is counted under: the portal user, else the 3CX extension, else "-" (nobody took it). */
const personKey = (userId: string, extension: string) => (userId ? `u:${userId}` : extension ? `x:${extension}` : "-");
function personFilter(key: string): Record<string, any> | null {
  if (key === "-") return { user_id: "", extension: "" };
  if (key.startsWith("u:")) return { user_id: key.slice(2) };
  if (key.startsWith("x:")) return { user_id: "", extension: key.slice(2) };
  return null;
}

const row = (c: any) => ({
  id: String(c._id),
  started_at: c.started_at,
  direction: c.direction,
  status: c.status,
  talk_seconds: c.talk_seconds ?? 0,
  ring_seconds: c.ring_seconds ?? 0,
  number: c.number ?? "",
  extension: c.extension ?? "",
  agent_name: c.agent_name ?? "",
  user_id: c.user_id ?? "",
  user_name: c.user_name ?? "",
  person: personKey(c.user_id ?? "", c.extension ?? ""),
  student_id: c.student_id,
  student_name: c.student_name ?? "",
  student_code: c.student_code ?? "",
  recordings: recordingCount(c),
  reason: c.reason ?? "",
  not_student: !!c.not_student,
});

/** Midnight UAE time today, as a UTC timestamp. */
const uaeMidnight = () => {
  const d = new Date(Date.now() + 4 * 3_600_000);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime() - 4 * 3_600_000;
};

const count = (status: string) => ({ $sum: { $cond: [{ $eq: ["$status", status] }, 1, 0] } });

/**
 * POST /api/functions/getCalls
 * Body: { studentId } — that student's calls; or
 *       { range: "today"|"7"|"30"|"90", status?, direction?, studentsOnly?, teams?: string[], people?: string[] } — calls in that period.
 *       (`person`, one key, still works.) Ticked teams and people narrow the list and totals together (the user, 2026-10-27).
 * Returns: { calls (newest first, capped), total, truncated, stats, people, teams, threecx, can_sync }
 * — stats and people cover every matching call, not only the ones listed; `people` only the ticked teams'.
 */
export async function getCalls(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  const and: any[] = [];
  const studentId = str(body?.studentId, 40);
  if (studentId) {
    const scope = await studentScopeFilter(user);
    if (scope) and.push(scope);
  } else {
    const takers = await takenByIds(user);
    if (takers) and.push({ user_id: { $in: [...takers] } });
  }
  let range: string | null = null;
  if (studentId) {
    and.push({ student_id: studentId });
  } else {
    range = ["today", "7", "30", "90"].includes(String(body?.range)) ? String(body.range) : "7";
    const since = range === "today" ? uaeMidnight() : Date.now() - Number(range) * DAY_MS;
    and.push({ started_at: { $gte: new Date(since).toISOString() } });
  }
  if (["answered", "missed", "no_answer"].includes(body?.status)) and.push({ status: body.status });
  if (["in", "out"].includes(body?.direction)) and.push({ direction: body.direction });
  // "Students only": leave out calls with numbers that aren't students' (kept since 2026-12-16).
  if (body?.studentsOnly === true) and.push({ not_student: { $ne: true } });
  const base = and.length ? { $and: and } : {};

  // Per person over everything matching (the person filter narrows the list and totals, not this table).
  const grouped = await col(CALLS).aggregate([
    { $match: base },
    {
      $group: {
        _id: { u: { $ifNull: ["$user_id", ""] }, x: { $ifNull: ["$extension", ""] } },
        user_name: { $first: "$user_name" },
        agent_name: { $first: "$agent_name" },
        calls: { $sum: 1 },
        answered: count("answered"),
        missed: count("missed"),
        no_answer: count("no_answer"),
        talk_seconds: { $sum: { $ifNull: ["$talk_seconds", 0] } },
        recorded: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ["$recording_ids", []] } }, 0] }, 1, 0] } },
      },
    },
  ]).toArray();
  const index = await loadTeams();
  const people = new Map<string, any>();
  for (const g of grouped as any[]) {
    const key = personKey(g._id.u, g._id.x);
    const team = index.teamOf(g._id.u);
    const p = people.get(key) ?? {
      key,
      user_id: g._id.u,
      extension: g._id.x,
      name: g.user_name || g.agent_name || (g._id.x ? `Ext ${g._id.x}` : "Nobody — not answered"),
      team_id: team?.id ?? "",
      team_name: team?.name ?? "",
      calls: 0, answered: 0, missed: 0, no_answer: 0, talk_seconds: 0, recorded: 0,
    };
    for (const k of ["calls", "answered", "missed", "no_answer", "talk_seconds", "recorded"]) p[k] += g[k] ?? 0;
    people.set(key, p);
  }

  // The teams anybody here is on, with their calls.
  const teams = new Map<string, { id: string; name: string; calls: number }>();
  for (const p of people.values()) {
    if (!p.team_id) continue;
    const t = teams.get(p.team_id) ?? { id: p.team_id, name: p.team_name, calls: 0 };
    t.calls += p.calls;
    teams.set(p.team_id, t);
  }

  const list = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 500);
  const teamIds = new Set(list(body?.teams));
  const personKeys = new Set([...list(body?.people), ...list(body?.person)]);
  const inTeams = [...people.values()].filter((p) => !teamIds.size || teamIds.has(p.team_id));
  const pick = inTeams.filter((p) => !personKeys.size || personKeys.has(p.key));
  const stats = { calls: 0, answered: 0, missed: 0, no_answer: 0, talk_seconds: 0, recorded: 0 } as Record<string, number>;
  for (const p of pick) for (const k of Object.keys(stats)) stats[k] += p[k] ?? 0;

  const limit = studentId ? 500 : 2000;
  const narrowed = teamIds.size || personKeys.size;
  const tookBy = pick.map((p) => personFilter(p.key)).filter(Boolean) as Record<string, any>[];
  const match = !narrowed ? base : tookBy.length ? { $and: [...and, { $or: tookBy }] } : { _id: { $in: [] } };
  const docs = await col(CALLS).find(match).sort({ started_at: -1 }).limit(limit).toArray();

  const s = await getCallSettings();
  return json({
    calls: docs.map(row),
    total: stats.calls,
    truncated: stats.calls > docs.length,
    stats,
    people: inTeams.sort((a, b) => b.calls - a.calls),
    teams: [...teams.values()].sort((a, b) => b.calls - a.calls),
    range,
    threecx: {
      connected: threecxConfigured(),
      updated_at: s.last_ok_at ?? null,
      first_import_done: !!s.backfilled_at,
      running: !!(s.lock_until && Date.parse(s.lock_until) > Date.now()),
      backfill_days: BACKFILL_DAYS,
      // What went wrong, for admin roles only.
      error: isAdmin(user) ? s.last_error ?? null : null,
    },
    can_sync: user.app_role === "super_admin",
  });
}

/**
 * POST /api/functions/getCallRecording
 * Body: { callId, index? } → { url } — a link valid 10 minutes, for whoever may
 * see the call. Each one is noted in the audit log (who opened which recording).
 */
export async function getCallRecording(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  const oid = toObjectId(str(body?.callId, 40));
  if (!oid) return error("callId is required", 400);
  const index = Number.isInteger(Number(body?.index)) ? Number(body.index) : 0;
  const call: any = await col(CALLS).findOne({ _id: oid });
  if (!call) return notFound();
  if (!(await canSeeCall(user, call))) return forbidden();
  if (!recordingSource(call, index)) return error("No recording for this call", 404);
  await col("logs").insertOne({
    timestamp: new Date().toISOString(),
    user_id: user.id, user_email: user.email, user_name: user.full_name, user_role: user.app_role,
    action_type: "call_recording_opened",
    entity_type: "StudentCall",
    entity_id: String(call._id),
    details: JSON.stringify({ student: call.student_name, student_id: call.student_id, started_at: call.started_at, number: call.number, recording: index }),
    success: true,
  } as any);
  return json({ url: recordingPath(String(call._id), index, user.id), expires_in: LINK_TTL_S });
}

/** POST /api/functions/syncCallsNow — Super Admin: fetch new calls from 3CX now (the first import runs in the background). */
export async function syncCallsNow(_req: Request, user: AuthUser): Promise<Response> {
  if (user.app_role !== "super_admin") return forbidden();
  if (!threecxConfigured()) return error("3CX is not connected — set THREECX_URL, THREECX_CLIENT_ID and THREECX_API_KEY on the server", 400);
  const s = await getCallSettings();
  const firstImport = `The first import is running — ${BACKFILL_DAYS} days of calls. This can take a few minutes.`;
  if (s.lock_until && Date.parse(s.lock_until) > Date.now()) {
    return json({ started: true, message: s.backfilled_at ? "A sync is already running — new calls show in a minute." : firstImport });
  }
  await syncExtensions().catch(() => null); // failures show in "Test connection"
  if (!s.backfilled_at) {
    void syncCalls(who(user));
    return json({ started: true, message: firstImport });
  }
  const r = await syncCalls(who(user));
  return r.ok ? json(r) : error(r.error || r.skipped || "The sync failed", 400);
}

/**
 * POST /api/functions/testThreecx — Super Admin. Checks the connection step by
 * step (sign in, users and extensions, the last 24 hours of the call log, one
 * recording) and returns a few raw rows with how they were read.
 */
export async function testThreecx(_req: Request, user: AuthUser): Promise<Response> {
  if (user.app_role !== "super_admin") return forbidden();
  const steps: { name: string; ok: boolean; detail: string }[] = [];
  if (!threecxConfigured()) {
    return json({ ok: false, steps: [{ name: "Settings", ok: false, detail: "THREECX_URL, THREECX_CLIENT_ID and THREECX_API_KEY are not all set on the server" }] });
  }
  steps.push({ name: "Settings", ok: true, detail: `${config.threecx.url} · client ${config.threecx.clientId}` });

  try {
    const res = await threecxFetch("/xapi/v1/Defs?$select=Id", { timeoutMs: 30_000 });
    const version = res.headers.get("x-3cx-version") ?? "";
    await res.body?.cancel();
    steps.push({ name: "Sign in", ok: res.ok, detail: res.ok ? `Connected${version ? ` — 3CX ${version}` : ""}` : `HTTP ${res.status}` });
    if (!res.ok) return json({ ok: false, steps });
  } catch (err) {
    steps.push({ name: "Sign in", ok: false, detail: message(err) });
    return json({ ok: false, steps });
  }

  try {
    const r = await syncExtensions();
    steps.push({ name: "Extensions", ok: true, detail: `${r.threecx_users} 3CX users; ${r.matched} matched to portal users by email${r.updated ? `, ${r.updated} extension(s) filled in` : ""}` });
  } catch (err) {
    steps.push({ name: "Extensions", ok: false, detail: message(err) });
  }

  let sample: any[] = [];
  let parsed: any[] = [];
  try {
    const to = Date.now();
    const data = await threecxJson<{ value?: any[] }>(callLogPath(to - DAY_MS, to, 0, 200));
    const rows = Array.isArray(data?.value) ? data.value : [];
    const groups = groupRows(rows);
    const students = await studentsByPhone();
    const calls = groups.map((g) => parseCall(g, (k) => students.has(k))).filter((c): c is NonNullable<typeof c> => !!c);
    steps.push({
      name: "Call log",
      ok: true,
      detail: `${rows.length} rows in the last 24 hours → ${groups.length} calls, ${calls.length} with students (${calls.filter((c) => recordingCount(c)).length} recorded)`,
    });
    sample = rows.slice(0, 3);
    parsed = calls.slice(0, 5).map((c) => ({ ...c, student: students.get(c.number_key)?.full_name ?? null }));
  } catch (err) {
    steps.push({ name: "Call log", ok: false, detail: message(err) });
  }

  const recorded = parsed.find((c) => c.recording_ids?.length);
  if (recorded) {
    try {
      const res = await threecxFetch(`/xapi/v1/Recordings/Pbx.DownloadRecording(recId=${recorded.recording_ids[0]})`, { timeoutMs: 60_000, headers: { Range: "bytes=0-1023" } });
      await res.body?.cancel();
      steps.push({ name: "Recordings", ok: res.ok, detail: res.ok ? `A recording opened (${res.headers.get("content-type") || "audio"})` : `HTTP ${res.status}` });
    } catch (err) {
      steps.push({ name: "Recordings", ok: false, detail: message(err) });
    }
  } else {
    steps.push({ name: "Recordings", ok: true, detail: "No recorded call with a student in the last 24 hours to try" });
  }
  return json({ ok: steps.every((s) => s.ok), steps, sample, parsed });
}

/* ── The Call button: 3CX rings your own extension, then dials the student ── */

/** The caller's 3CX extension — typed on Personnel, or filled in from 3CX by email. */
async function extensionOf(user: AuthUser): Promise<string> {
  const oid = toObjectId(user.id);
  const me: any = oid ? await col("users").findOne({ _id: oid as any }, { projection: { extension: 1 } }) : null;
  return str(me?.extension, 10);
}

/**
 * POST /api/functions/getClickToCall — whether this person's Call buttons place the call through 3CX (their
 * extension is known and 3CX is connected); otherwise they stay a tel: link for the 3CX app. `web_client_url` is
 * where the 3CX web client opens (the 3CX call starts there).
 */
export async function getClickToCall(_req: Request, user: AuthUser): Promise<Response> {
  const extension = await extensionOf(user);
  return json({ enabled: threecxConfigured() && !!extension, extension, web_client_url: threecxConfigured() ? config.threecx.url : "" });
}

/** An app on a computer — the 3CX web client's browser phone first — not the phone app alone. */
function computerDevice(devices: any[]): any | null {
  const ua = (d: any) => String(d?.user_agent ?? "");
  return devices.find((d) => /web|browser|webrtc/i.test(ua(d)))
    ?? devices.find((d) => ua(d) && !/mobile|android|iphone|ios/i.test(ua(d)))
    ?? null;
}

/**
 * POST /api/functions/callStudent { studentId, dial } — the Call button. The call starts on the caller's 3CX web
 * client: 3CX's own call window pops up there, they answer it (the green handset) and 3CX dials the student (Call
 * Control makecall from that device — explicit when more than one app is signed in). Without the web client (or
 * another app on a computer) open on their extension, they are told to open it. `dial` is the number the button
 * shows, and must be one of the student's numbers. Whoever may see the student may call them. The call itself
 * reaches the Calls page with the call sync, like any other.
 */
export async function callStudent(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  if (!threecxConfigured()) return error("3CX is not connected on this server", 409);
  const extension = await extensionOf(user);
  if (!extension) return error("Your 3CX extension is not set — an admin adds it on Personnel", 409);
  const sid = toObjectId(str(body?.studentId, 40));
  if (!sid) return error("studentId is required", 400);
  const s: any = await col("students").findOne({ _id: sid as any }, { projection: { phone: 1, primary_mentor_id: 1, common_cs: 1 } });
  if (!s) return notFound();
  const visible = await visibleMentorIds(user);
  if (visible && !isStudentOf(s, visible)) return forbidden("You can call only students you can see");
  const dial = str(body?.dial, 24).replace(/[^\d+]/g, "");
  const theirs = new Set(String(s.phone ?? "").split(/[\n\r/,;|]+| - /).map(phoneKey).filter(Boolean));
  if (!/^\+?\d{7,15}$/.test(dial) || !theirs.has(phoneKey(dial))) return error("That number is not on this student", 400);

  const ext = encodeURIComponent(extension);
  try {
    // Something has to be signed in on the extension for 3CX to ring it.
    const state = await threecxFetch(`/callcontrol/${ext}`, { timeoutMs: 15_000 });
    if (!state.ok) {
      await state.body?.cancel();
      return error(state.status === 404 ? `3CX has no extension ${extension}`
        : state.status === 403 ? `3CX does not let the portal control extension ${extension} — check the API client's Call Control access in 3CX`
        : `3CX could not look up extension ${extension} (HTTP ${state.status})`, 502);
    }
    const dn: any = await state.json().catch(() => null);
    const devices = Array.isArray(dn?.devices) ? dn.devices : [];
    const device = computerDevice(devices);
    if (!device) {
      return error(`Your 3CX web client is not open on extension ${extension} — open it, sign in, let it use the microphone so it can take calls, then call again`,
        409, { web_client_url: config.threecx.url });
    }

    // That device by itself; the extension as a whole if 3CX will not take the device (it still rings the web client).
    let res = await threecxPost(`/callcontrol/${ext}/devices/${encodeURIComponent(String(device.device_id ?? ""))}/makecall`, { destination: dial, timeout: 30 });
    if (!res.ok && res.status !== 403) {
      await res.body?.cancel();
      res = await threecxPost(`/callcontrol/${ext}/makecall`, { destination: dial, timeout: 30 });
    }
    const out: any = await res.json().catch(() => null);
    if (!res.ok || /fail/i.test(String(out?.finalstatus ?? ""))) {
      const said = String(out?.reasontext || out?.reason || "").trim();
      return error(`3CX could not place the call — ${res.status === 403 ? `the API client may not control extension ${extension}`
        : res.status === 424 ? "your 3CX web client did not answer 3CX" : said || `HTTP ${res.status}`}`, 502);
    }
    const app = String(device.user_agent ?? "") || "3CX web client";
    return json({
      ok: true, extension, dial, device: app, ringing: [app],
      call_id: out?.result?.callid ?? null, participant_id: out?.result?.id ?? null,
    });
  } catch (err) {
    return error(message(err), 502);
  }
}

/**
 * POST /api/functions/getMyCallState { callId?, dial? } — the call window: this call on the caller's own extension,
 * as 3CX has it now (status, the other party), and what is signed in on the extension. Only their own extension.
 */
export async function getMyCallState(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  if (!threecxConfigured()) return error("3CX is not connected on this server", 409);
  const extension = await extensionOf(user);
  if (!extension) return error("Your 3CX extension is not set", 409);
  const callId = Number(body?.callId) || 0;
  const key = phoneKey(str(body?.dial, 24));
  try {
    const r = await threecxFetch(`/callcontrol/${encodeURIComponent(extension)}`, { timeoutMs: 10_000 });
    if (!r.ok) {
      await r.body?.cancel();
      return error(`3CX could not look up extension ${extension} (HTTP ${r.status})`, 502);
    }
    const dn: any = await r.json().catch(() => null);
    const parts: any[] = Array.isArray(dn?.participants) ? dn.participants : [];
    // This call: by its 3CX call id, else by the student's number, else the only one there is.
    const mine = parts.find((p) => callId && Number(p?.callid) === callId)
      ?? parts.find((p) => key && [p?.party_caller_id, p?.party_dn].some((n) => phoneKey(String(n ?? "")) === key))
      ?? (parts.length === 1 ? parts[0] : null);
    return json({
      extension,
      devices: (Array.isArray(dn?.devices) ? dn.devices : []).map((d: any) => String(d?.user_agent ?? "")).filter(Boolean),
      participant: mine ? {
        id: mine.id ?? null, status: String(mine.status ?? ""), callid: mine.callid ?? null,
        party: String(mine.party_caller_name || mine.party_caller_id || mine.party_dn || ""),
      } : null,
    });
  } catch (err) {
    return error(message(err), 502);
  }
}

/** POST /api/functions/hangUpMyCall { participantId } — Hang up: drops the caller's own leg of the call (3CX "drop"). */
export async function hangUpMyCall(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  const id = Number(body?.participantId);
  if (!Number.isInteger(id) || id <= 0) return error("participantId is required", 400);
  if (!threecxConfigured()) return error("3CX is not connected on this server", 409);
  const extension = await extensionOf(user);
  if (!extension) return error("Your 3CX extension is not set", 409);
  try {
    const res = await threecxPost(`/callcontrol/${encodeURIComponent(extension)}/participants/${id}/drop`, {});
    const out: any = await res.json().catch(() => null);
    if (!res.ok) return error(`3CX could not hang up — ${String(out?.reasontext || out?.reason || "").trim() || `HTTP ${res.status}`}`, 502);
    return json({ ok: true });
  } catch (err) {
    return error(message(err), 502);
  }
}
