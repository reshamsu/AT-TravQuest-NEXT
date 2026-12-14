
import { supabaseAdmin } from "@/lib/supabase-admin";
import {
  ROLE_DB_TO_KEY,
  ROLE_RANK,
  type Role,
} from "@/lib/permissions";
import { verifyPassword } from "@/lib/password";

interface AcUserRow {
  email: string;
  role: string;
  status: string;
  company: string;
  password_hash: string | null;
  name: string | null;
}

const VALID_ROLES = new Set<Role>([
  "developer",
  "super_admin",
  "admin",
  "manager",
  "agent",
  "staff",
]);

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function getBootstrapEmail(): string | undefined {
  const value =
    process.env.ALLOWED_EMAIL ||
    process.env.NEXT_PUBLIC_ALLOWED_EMAIL;

  return value ? normalizeEmail(value) : undefined;
}

/**
 * Retrieve user records.
 * Database errors are thrown rather than silently treated as missing users.
 */
async function findUserRows(email: string): Promise<AcUserRow[]> {
  const normalized = normalizeEmail(email);

  const { data, error } = await supabaseAdmin
    .from("ac_users")
    .select("email, role, status, company, password_hash, name")
    .ilike("email", normalized);

  if (error) {
    console.error("User directory lookup failed:", {
      message: error.message,
      code: error.code,
    });

    throw new Error("Unable to retrieve user account.");
  }

  return (data ?? []) as AcUserRow[];
}

/**
 * Convert database role to application role.
 */
function normalizeRole(raw: string): Role {
  const role = ROLE_DB_TO_KEY[raw];

  if (!role || !VALID_ROLES.has(role)) {
    throw new Error(`Invalid role configured in user directory: ${raw}`);
  }

  return role;
}

/**
 * Check whether an email is authorized to sign in.
 */
export async function isAuthorizedEmail(
  email: string
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  const bootstrapEmail = getBootstrapEmail();

  if (bootstrapEmail && normalized === bootstrapEmail) {
    return true;
  }

  const rows = await findUserRows(normalized);

  return rows.some(
    (row) =>
      normalizeEmail(row.email) === normalized &&
      row.status === "Active"
  );
}

/**
 * Verify email and password.
 */
export async function verifyCredentials(
  email: string,
  password: string
): Promise<boolean> {
  const normalized = normalizeEmail(email);
  const bootstrapEmail = getBootstrapEmail();

  const isBootstrapOwner =
    !!bootstrapEmail && normalized === bootstrapEmail;

  const rows = await findUserRows(normalized);

  const match = isBootstrapOwner
    ? rows.find(
        (row) => normalizeEmail(row.email) === normalized
      )
    : rows.find(
        (row) =>
          normalizeEmail(row.email) === normalized &&
          row.status === "Active"
      );

  if (match?.password_hash) {
    return verifyPassword(password, match.password_hash);
  }

  // Preserve the legacy fallback only outside production.
  if (
    process.env.NODE_ENV !== "production" &&
    (match || isBootstrapOwner)
  ) {
    return password === (process.env.DEMO_PASSWORD ?? "password");
  }

  return false;
}

/**
 * Resolve the highest-ranked role for an email.
 */
export async function resolveRole(email: string): Promise<Role> {
  const normalized = normalizeEmail(email);
  const rows = await findUserRows(normalized);

  if (rows.length > 0) {
    return rows
      .map((row) => normalizeRole(row.role))
      .sort(
        (a, b) => ROLE_RANK[b] - ROLE_RANK[a]
      )[0];
  }

  const bootstrapEmail = getBootstrapEmail();

  if (bootstrapEmail && normalized === bootstrapEmail) {
    return "developer";
  }

  return "staff";
}

/**
 * Resolve the user's display name.
 */
export async function resolveDisplayName(
  email: string
): Promise<string | undefined> {
  const normalized = normalizeEmail(email);
  const rows = await findUserRows(normalized);

  return (
    rows.find(
      (row) =>
        normalizeEmail(row.email) === normalized &&
        row.name?.trim()
    )?.name?.trim() || undefined
  );
}
