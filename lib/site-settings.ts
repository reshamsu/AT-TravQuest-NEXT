
import { supabaseAdmin } from "@/lib/supabase-admin";

const NAMESPACE = `${
  process.env.NEXT_PUBLIC_COMPANY ?? "TravQuest"
}:`;

/**
 * Retrieve administrator-defined website settings.
 *
 * Returns an empty object when the database query fails,
 * allowing callers to retain their environment-variable fallbacks.
 */
export async function getSiteSettings(
  keys: string[]
): Promise<Record<string, string>> {
  if (keys.length === 0) {
    return {};
  }

  const uniqueKeys = [...new Set(keys)];

  try {
    const { data, error } = await supabaseAdmin
      .from("ac_settings")
      .select("key, value")
      .in(
        "key",
        uniqueKeys.map((key) => `${NAMESPACE}${key}`)
      );

    if (error) {
      console.error("Site settings lookup failed:", {
        message: error.message,
        code: error.code,
      });

      return {};
    }

    const result: Record<string, string> = {};

    for (const row of data ?? []) {
      const key = row.key.slice(NAMESPACE.length);
      result[key] = row.value;
    }

    return result;
  } catch (error) {
    console.error("Site settings unexpected error:", {
      message:
        error instanceof Error
          ? error.message
          : "Unknown error",
    });

    return {};
  }
}
