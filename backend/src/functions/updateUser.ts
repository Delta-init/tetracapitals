import { col } from "../db";
import { json, error, forbidden } from "../lib/response";
import { serialize, toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { refreshStudentCsNames } from "../students/csNames";

const ALLOWED = new Set(["super_admin", "admin", "broker_admin", "academic_head", "cs_manager"]);

export async function updateUser(req: Request, caller: AuthUser): Promise<Response> {
  if (!ALLOWED.has(caller.app_role)) return forbidden();
  const body: any = await req.json().catch(() => null);
  if (!body?.userId || !body?.userData) return error("userId and userData are required", 400);
  const oid = toObjectId(body.userId);
  if (!oid) return error("Invalid userId", 400);
  // Forbid password_hash being set through this path; require explicit password endpoint
  let { password_hash, _id, id, ...patch } = body.userData ?? {};
  // A CS Manager (2026-10-13): only a CS account, and only its name, 3CX extension, Up Head (its team) and whether it
  // takes new students — never the role, commission plan or status. Its email too since 2026-12-10.
  if (caller.app_role === "cs_manager") {
    const target: any = await col("users").findOne({ _id: oid }, { projection: { app_role: 1 } });
    if (target?.app_role !== "cs") return forbidden("A CS Manager edits CS accounts only");
    const MAY = ["full_name", "email", "extension", "extension_source", "up_head_id", "up_head_name", "no_auto_assign"];
    patch = Object.fromEntries(Object.entries(patch).filter(([k]) => MAY.includes(k)));
  }
  // The email (2026-12-10): a Super Admin or Admin changes it — a valid address, lower-cased, nobody else's. The id stays,
  // so students, commission and history stay with them; other systems that find them by email are changed by hand.
  let emailChange: { from: string; to: string; name: string } | null = null;
  if ("email" in patch) {
    const target: any = await col("users").findOne({ _id: oid }, { projection: { email: 1, full_name: 1 } });
    if (!target) return error("No such user", 404);
    const to = String(patch.email ?? "").trim().toLowerCase();
    const from = String(target.email ?? "").trim().toLowerCase();
    if (to === from) {
      delete patch.email;
    } else {
      if (!["super_admin", "admin", "cs_manager"].includes(caller.app_role)) return forbidden("Only a Super Admin, Admin or CS Manager changes the email");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return error("Enter a valid email", 400);
      const esc = to.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const taken: any = await col("users").findOne({ _id: { $ne: oid }, email: { $regex: `^\\s*${esc}\\s*$`, $options: "i" } }, { projection: { full_name: 1 } });
      if (taken) return error(`${to} is already ${taken.full_name || "another user"}'s email`, 409);
      patch.email = to;
      emailChange = { from: target.email ?? "", to, name: target.full_name ?? "" };
    }
  }
  patch.updated_date = new Date().toISOString();
  await col("users").updateOne({ _id: oid }, { $set: patch });
  // A new name goes onto their students too (2026-12-10) — the name each student shows, here and in the LMS.
  if ("full_name" in patch) await refreshStudentCsNames([String(oid)], true);
  if (emailChange) {
    await col("logs").insertOne({
      timestamp: patch.updated_date,
      user_id: caller.id, user_email: caller.email, user_name: caller.full_name, user_role: caller.app_role,
      action_type: "change_user_email",
      entity_type: "User",
      entity_id: String(oid),
      details: JSON.stringify({ target_user: emailChange.name, from: emailChange.from, to: emailChange.to }),
      success: true,
      created_date: patch.updated_date,
    } as any);
  }
  const updated = await col("users").findOne({ _id: oid }, { projection: { password_hash: 0 } });
  return json({ user: serialize(updated) });
}
