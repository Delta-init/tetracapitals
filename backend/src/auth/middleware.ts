import { col } from "../db";
import { verifyJwt } from "./jwt";
import { serialize } from "../lib/id";
import { toObjectId } from "../lib/id";
import { getDownlineIds } from "../lib/scope";
import { csManagerReach } from "../lib/userLocation";
import { ACTS_AS } from "../lib/roles";

/** A user as every check sees them: a stored role that acts as another (Broker Admin + MT5 Desk → broker admin) takes
 *  that role, and keeps its own on `role_key`. */
function withAccessRole(user: AuthUser): AuthUser {
  const as = ACTS_AS[user.app_role];
  return as ? { ...user, app_role: as, role_key: user.app_role } : user;
}

export interface AuthUser {
  id: string;
  email: string;
  full_name?: string;
  app_role: string;
  commission_rate?: number;
  upline_commission_percentage?: number;
  [k: string]: unknown;
}

/**
 * Resolve the authenticated user from a request's Authorization header.
 * Loads the latest user document from MongoDB so role changes take effect immediately.
 *
 * Impersonation: if the request carries an `X-Impersonate-User-Id` header
 * AND the real (token-bearing) user is super_admin or admin, the returned
 * AuthUser is the impersonated target — so downstream handlers see the
 * impersonated identity for permission checks and ownership comparisons.
 * The original admin id is preserved on `_impersonatedBy` for auditing.
 */
export async function getAuthUser(req: Request): Promise<AuthUser | null> {
  const auth = req.headers.get("authorization") ?? req.headers.get("Authorization");
  if (!auth) return null;
  const [scheme, token] = auth.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  const claims = await verifyJwt(token);
  if (!claims) return null;
  const oid = toObjectId(claims.sub);
  if (!oid) return null;
  const userDoc = await col("users").findOne({ _id: oid });
  if (!userDoc) return null;
  // An account switched off from the Root portal stops working at once, not
  // when its token next expires.
  if ((userDoc as any).status === "inactive") return null;
  // Strip password before exposing.
  const { password_hash, ...safe } = userDoc as any;
  const realUser = serialize(safe) as AuthUser;

  // Impersonation handoff.
  const impersonateId = req.headers.get("x-impersonate-user-id") ?? req.headers.get("X-Impersonate-User-Id");
  // A team's leader — a Chief Mentor or CS Manager — views as a CS of their own team only (the user, 2026-10-08).
  const leads = realUser.app_role === "chief_mentor" || realUser.app_role === "cs_manager";
  if (impersonateId && (["super_admin", "admin"].includes(realUser.app_role) || leads)) {
    const targetOid = toObjectId(impersonateId);
    if (targetOid) {
      const targetDoc = await col("users").findOne({ _id: targetOid });
      // A CS Manager views as any active CS, in any team (the user, 2026-10-09) — their own location's only (2026-10-14:
      // Dubai's CS Manager never Bangalore's CSs).
      const active = (targetDoc as any)?.status !== "inactive";
      const isCs = (targetDoc as any)?.app_role === "cs" && active;
      // A Chief views as any active member of their own team — its CSs and mentors (the user, 2026-11-17: "their team
      // members only"); never a CS Manager (who reaches every CS of the location), another Chief or an admin.
      const CHIEF_TARGETS = ["cs", "senior_mentor", "junior_mentor", "subjunior_mentor", "assistance"];
      const teamCs = leads && (realUser.app_role === "cs_manager"
        ? isCs && !!(await csManagerReach(realUser))?.ids.includes(impersonateId)
        : active && CHIEF_TARGETS.includes(String((targetDoc as any)?.app_role)) && (await getDownlineIds(realUser.id)).includes(impersonateId));
      // Anybody but a Super Admin — the Personnel page never offers one, and the server doesn't take one either.
      if (targetDoc && (targetDoc as any).app_role !== "super_admin" && (!leads || teamCs)) {
        const { password_hash: _pw, ...targetSafe } = targetDoc as any;
        const target = serialize(targetSafe) as AuthUser;
        // Stamp the real admin so audit logs and request-scoped logic can read it.
        (target as any)._impersonatedBy = { id: realUser.id, email: realUser.email, full_name: realUser.full_name };
        return withAccessRole(target);
      }
    }
  }

  return withAccessRole(realUser);
}

export async function requireAuth(req: Request): Promise<AuthUser | Response> {
  const user = await getAuthUser(req);
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  return user;
}
