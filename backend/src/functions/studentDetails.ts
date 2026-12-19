import { col } from "../db";
import { json, error, forbidden, notFound } from "../lib/response";
import { toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { visibleMentorIds, isStudentOf } from "../students/followups";
import { recordHistory } from "../students/history";
import { LANGUAGES, languageOf } from "../students/language";
import { mt5EmailOf, MT5_EMAIL_INVALID, carryMt5EmailToOpenRequests } from "../finance/funding";

/** The details a student's people may change, and what the history calls them. `email` is their LMS email, the
 *  primary one; `mt5_email` the one their MT5 account is under, for funding requests only (2026-11-10). */
const FIELDS: Record<string, string> = { full_name: "Name", email: "LMS email", mt5_email: "MT5 email", phone: "Phone", country: "Country", language: "Language" };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST /api/functions/updateStudentDetails { studentId, full_name?, email?, mt5_email?, phone?, country?, language? }
 *
 * A student's own details — name, email, phone, country and the language they study in — changed by the people who
 * look after them: their CS (or a CS they are Common with), the people above them and admin roles, the same people
 * who change their enrolment. Only these five fields (everything else stays with the full Edit Student form, admins
 * only). The email must be free — no other student has it; the language is one of the sales CRMs' four, or none.
 * Each change is in the student's history, from and to.
 */
export async function updateStudentDetails(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  const oid = toObjectId(String(body?.studentId ?? ""));
  if (!oid) return error("studentId is required", 400);
  const s: any = await col("students").findOne({ _id: oid });
  if (!s) return notFound();
  const visible = await visibleMentorIds(user);
  if (visible && !isStudentOf(s, visible)) {
    return forbidden("Only this student's CS (or a CS they are Common with), the people above them and admins can change their details");
  }

  const data: Record<string, string> = {};
  for (const f of Object.keys(FIELDS)) {
    if (typeof body?.[f] !== "string") continue;
    let v = body[f].replace(/\s+/g, " ").trim().slice(0, 200);
    if (f === "language" && v) {
      v = languageOf(v);
      if (!v) return error(`The language is one of ${LANGUAGES.join(", ")} — or none`, 400);
    }
    // The MT5 email: one address, lower-cased — or none, and their LMS email is used.
    if (f === "mt5_email") {
      const m = mt5EmailOf(v);
      if (m === null) return error(MT5_EMAIL_INVALID, 400);
      v = m;
    }
    if (v !== String(s[f] ?? "").trim()) data[f] = v;
  }
  if ("full_name" in data && !data.full_name) return error("The name cannot be empty", 400);
  if (data.email) {
    if (!EMAIL.test(data.email)) return error("That is not an email address", 400);
    const taken: any = await col("students").findOne(
      { _id: { $ne: oid }, email: { $regex: `^${data.email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } },
      { projection: { student_code: 1, full_name: 1 } },
    );
    if (taken) return error(`${taken.student_code} ${taken.full_name} already has this email`, 409);
  }
  if (!Object.keys(data).length) return json({ unchanged: true });

  const now = new Date().toISOString();
  const who = user.full_name || user.email || "somebody";
  await col("students").updateOne({ _id: oid }, { $set: { ...data, updated_date: now } });
  // Their MT5 email (or the LMS email it falls back to) changed: their open requests go on the new one (2026-12-19).
  await carryMt5EmailToOpenRequests(String(oid), s, { ...s, ...data });
  await recordHistory([{
    student_id: String(oid), at: now, type: "details_changed",
    text: `Details changed — ${Object.entries(data).map(([f, v]) => `${FIELDS[f]}: ${String(s[f] ?? "").trim() || "none"} → ${v || "none"}`).join("; ")}`,
    by_id: user.id, by_name: who,
    from: Object.fromEntries(Object.keys(data).map((f) => [f, s[f] ?? ""])), to: data,
  }]);
  return json({ ...data, updated_date: now });
}
