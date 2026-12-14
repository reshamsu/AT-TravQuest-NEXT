
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { requireRole } from "@/lib/auth-guard";

export const dynamic = "force-dynamic";

const NAMESPACE = `${
  process.env.NEXT_PUBLIC_COMPANY ?? "TravQuest"
}:`;

// Only settings intended for public website visitors.
const PUBLIC_SETTINGS: Record<string, string | undefined> = {
  app_name: process.env.NEXT_PUBLIC_APP_NAME,
  contact_email: process.env.NEXT_PUBLIC_EMAIL,
  contact_phone: process.env.NEXT_PUBLIC_PHONE,
  whatsapp_number: process.env.NEXT_PUBLIC_WHATSAPP_NUMBER,
  whatsapp_message: process.env.NEXT_PUBLIC_WHATSAPP_MESSAGE,
  instagram_url: process.env.NEXT_PUBLIC_INSTAGRAM_URL,
  facebook_url: process.env.NEXT_PUBLIC_FACEBOOK_URL,
  linkedin_url: process.env.NEXT_PUBLIC_LINKEDIN_URL,
};

function isPublicKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(
    PUBLIC_SETTINGS,
    key
  );
}

function jsonError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status }
  );
}

/**
 * GET public website settings.
 */
export async function GET(req: NextRequest) {
  try {
    const keysParam = req.nextUrl.searchParams.get("keys");

    const requestedKeys = keysParam
      ? [...new Set(keysParam.split(",").map((key) => key.trim()))]
      : Object.keys(PUBLIC_SETTINGS);

    if (
      requestedKeys.length === 0 ||
      requestedKeys.some((key) => !isPublicKey(key))
    ) {
      return jsonError("Invalid settings request.", 400);
    }

    const query = supabaseAdmin
      .from("ac_settings")
      .select("key, value")
      .in(
        "key",
        requestedKeys.map((key) => `${NAMESPACE}${key}`)
      );

    const { data, error } = await query;

    if (error) {
      console.error("Public settings database error:", {
        message: error.message,
        code: error.code,
      });

      return jsonError("Unable to load website settings.", 500);
    }

    const result: Record<string, string> = {};

    for (const key of requestedKeys) {
      const fallback = PUBLIC_SETTINGS[key];

      if (fallback !== undefined) {
        result[key] = fallback;
      }
    }

    for (const row of data ?? []) {
      const key = row.key.slice(NAMESPACE.length);

      if (isPublicKey(key) && requestedKeys.includes(key)) {
        result[key] = row.value;
      }
    }

    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "no-store",
      },
    });

  } catch (error) {
    console.error("GET /api/settings failed:", {
      message:
        error instanceof Error
          ? error.message
          : "Unknown error",
    });

    return jsonError("Unable to load website settings.", 500);
  }
}

/**
 * POST settings — administrator access required.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await requireRole(req, "admin");

    if (auth instanceof NextResponse) {
      return auth;
    }

    const body = await req.json();

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return jsonError("Invalid settings payload.", 400);
    }

    const entries = Object.entries(
      body as Record<string, unknown>
    );

    if (entries.length === 0) {
      return NextResponse.json({ ok: true });
    }

    if (
      entries.length > 50 ||
      entries.some(
        ([key, value]) =>
          !isPublicKey(key) ||
          typeof value !== "string" ||
          value.length > 5000
      )
    ) {
      return jsonError("Invalid settings values.", 400);
    }

    const { error } = await supabaseAdmin
      .from("ac_settings")
      .upsert(
        entries.map(([key, value]) => ({
          key: `${NAMESPACE}${key}`,
          value: value as string,
        })),
        {
          onConflict: "key",
        }
      );

    if (error) {
      console.error("Settings update failed:", {
        message: error.message,
        code: error.code,
      });

      return jsonError("Unable to save settings.", 500);
    }

    return NextResponse.json({ ok: true });

  } catch (error) {
    console.error("POST /api/settings failed:", {
      message:
        error instanceof Error
          ? error.message
          : "Unknown error",
    });

    return jsonError("Unable to save settings.", 500);
  }
}
