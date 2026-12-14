
import { NextRequest, NextResponse } from "next/server";

import { parseSession, type Session } from "./session";
import { ROLE_RANK, type Role } from "./permissions";

/**
 * Validate a role at runtime.
 */
function isValidRole(role: unknown): role is Role {
  return (
    typeof role === "string" &&
    Object.prototype.hasOwnProperty.call(ROLE_RANK, role)
  );
}

/**
 * Retrieve the authenticated session.
 */
export async function getSession(
  req: NextRequest
): Promise<Session | null> {
  return parseSession(
    req.cookies.get("session")?.value
  );
}

/**
 * Verify that the caller has the required role.
 *
 * Returns the session on success, or an HTTP response
 * that the API route should return directly.
 */
export async function requireRole(
  req: NextRequest,
  minRole: Role
): Promise<{ session: Session } | NextResponse> {
  const session = await getSession(req);

  if (!session) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 }
    );
  }

  // Reject unexpected or invalid session roles.
  if (!isValidRole(session.role)) {
    return NextResponse.json(
      { error: "Invalid session role" },
      { status: 403 }
    );
  }

  // Validate the required role as well.
  if (!isValidRole(minRole)) {
    return NextResponse.json(
      { error: "Invalid permission configuration" },
      { status: 500 }
    );
  }

  const callerRank = ROLE_RANK[session.role];
  const requiredRank = ROLE_RANK[minRole];

  if (callerRank < requiredRank) {
    return NextResponse.json(
      { error: "Forbidden" },
      { status: 403 }
    );
  }

  return { session };
}

/**
 * Resolve tenant/company scope.
 *
 * Only the platform developer may select another company.
 * All other users remain restricted to their session company.
 */
export function resolveCompanyScope(
  session: Session,
  requested?: string | null
): string {
  if (
    !isValidRole(session.role) ||
    !session.company ||
    typeof session.company !== "string"
  ) {
    throw new Error("Invalid session company or role.");
  }

  if (session.role === "developer" && requested?.trim()) {
    return requested.trim();
  }

  return session.company;
}
