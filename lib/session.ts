
import type { Role } from "./permissions";

const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export interface Session {
  email: string;
  name?: string;
  picture?: string;
  provider?: string;
  role: Role;
  company: string;
  agentCode?: string;
  iat: number;
}

/**
 * Get the session signing secret.
 */
function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error(
      "SESSION_SECRET is missing or too short. Configure a secret of at least 32 characters."
    );
  }

  return secret;
}

/**
 * Encode bytes as Base64URL.
 */
function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/**
 * Decode Base64URL.
 */
function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid Base64URL value.");
  }

  const base64 = value
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const padded = base64.padEnd(
    Math.ceil(base64.length / 4) * 4,
    "="
  );

  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

/**
 * Generate an HMAC-SHA256 signature.
 */
async function sign(value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(getSessionSecret()),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(value)
  );

  return base64UrlEncode(new Uint8Array(signature));
}

/**
 * Constant-time signature comparison.
 */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }

  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return difference === 0;
}

/**
 * Create a signed session cookie.
 */
export async function createSessionCookie(
  payload: Omit<Session, "iat">
): Promise<string> {
  if (!payload.email || !payload.role || !payload.company) {
    throw new Error("Invalid session payload.");
  }

  const session: Session = {
    ...payload,
    email: payload.email.trim().toLowerCase(),
    iat: Math.floor(Date.now() / 1000),
  };

  const body = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(session))
  );

  const signature = await sign(body);

  return `${body}.${signature}`;
}

/**
 * Verify and decode a session cookie.
 */
export async function parseSession(
  value: string | undefined
): Promise<Session | null> {
  if (!value || value.length > 8192) {
    return null;
  }

  const separator = value.lastIndexOf(".");

  if (separator === -1) {
    return null;
  }

  const body = value.slice(0, separator);
  const providedSignature = value.slice(separator + 1);

  if (!body || !providedSignature) {
    return null;
  }

  try {
    const expectedSignature = await sign(body);

    if (!timingSafeEqual(expectedSignature, providedSignature)) {
      return null;
    }

    const decoded = new TextDecoder("utf-8", {
      fatal: true,
    }).decode(base64UrlDecode(body));

    const parsed = JSON.parse(decoded) as Partial<Session>;

    if (
      typeof parsed.email !== "string" ||
      !parsed.email.trim() ||
      typeof parsed.iat !== "number" ||
      !Number.isSafeInteger(parsed.iat) ||
      typeof parsed.role !== "string" ||
      typeof parsed.company !== "string" ||
      !parsed.company.trim()
    ) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);

    if (
      parsed.iat > now + 60 ||
      now - parsed.iat > SESSION_MAX_AGE_SECONDS
    ) {
      return null;
    }

    return parsed as Session;
  } catch {
    return null;
  }
}

/**
 * Session cookie settings.
 */
export const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  maxAge: SESSION_MAX_AGE_SECONDS,
  path: "/",
};
