
import { NextRequest, NextResponse } from "next/server";
import { isAuthorizedEmail, resolveRole } from "@/lib/user-directory";
import { createSessionCookie, SESSION_COOKIE_OPTIONS } from "@/lib/session";
import { DEFAULT_TENANT_COMPANY } from "@/lib/tenant";

function getPublicOrigin(req: NextRequest): string {
  if (process.env.NEXT_PUBLIC_APP_URL) {
    return process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "");
  }

  const forwardedHost = req.headers.get("x-forwarded-host");
  const forwardedProto = req.headers.get("x-forwarded-proto") || "https";

  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  return new URL(req.url).origin;
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const origin = getPublicOrigin(req);

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const error = searchParams.get("error");

  const redirectTo =
    state && state.startsWith("/") && !state.startsWith("//")
      ? state
      : "/dashboard";

  if (error || !code) {
    return NextResponse.redirect(
      `${origin}/login?error=oauth_failed`
    );
  }

  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    console.error("Missing Google OAuth credentials.");
    return NextResponse.redirect(
      `${origin}/login?error=not_configured`
    );
  }

  // IMPORTANT: This must match the redirect URI used
  // when initiating Google OAuth.
  const redirectUri =
    process.env.GOOGLE_REDIRECT_URI ||
    `${origin}/api/auth/google/callback`;

  try {
    // 1. Exchange authorization code for Google tokens.
    const tokenRes = await fetch(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
        cache: "no-store",
      }
    );

    if (!tokenRes.ok) {
      const tokenError = await tokenRes.text();

      console.error("Google token exchange failed:", {
        status: tokenRes.status,
        error: tokenError,
      });

      return NextResponse.redirect(
        `${origin}/login?error=token_exchange_failed`
      );
    }

    const tokens = await tokenRes.json();

    const accessToken = tokens.access_token;

    if (!accessToken) {
      throw new Error("Google did not return an access token.");
    }

    // 2. Fetch Google user profile.
    const profileRes = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        cache: "no-store",
      }
    );

    if (!profileRes.ok) {
      console.error(
        "Google profile request failed:",
        profileRes.status,
        await profileRes.text()
      );

      return NextResponse.redirect(
        `${origin}/login?error=profile_failed`
      );
    }

    const profile = await profileRes.json();

    if (
      !profile.sub ||
      !profile.email ||
      profile.email_verified !== true
    ) {
      throw new Error("Google profile is incomplete or email is unverified.");
    }

    // 3. Check application authorization.
    const authorized = await isAuthorizedEmail(profile.email);

    if (!authorized) {
      return NextResponse.redirect(
        `${origin}/login?error=unauthorized`
      );
    }

    // 4. Create application session.
    const session = await createSessionCookie({
      email: profile.email,
      name: profile.name || profile.email,
      role: await resolveRole(profile.email),
      company: DEFAULT_TENANT_COMPANY,
      provider: "google",
    });

    // 5. Redirect authenticated user.
    const response = NextResponse.redirect(
      `${origin}${redirectTo}`
    );

    response.cookies.set(
      "session",
      session,
      SESSION_COOKIE_OPTIONS
    );

    return response;

  } catch (err) {
    console.error("Google OAuth callback error:", err);

    return NextResponse.redirect(
      `${origin}/login?error=oauth_callback_failed`
    );
  }
}
