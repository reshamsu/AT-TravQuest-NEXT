
import { NextRequest, NextResponse } from "next/server";

import {
  isAuthorizedEmail,
  resolveRole,
} from "@/lib/user-directory";

import {
  createSessionCookie,
  SESSION_COOKIE_OPTIONS,
} from "@/lib/session";

import { DEFAULT_TENANT_COMPANY } from "@/lib/tenant";

export const dynamic = "force-dynamic";

const PRODUCTION_URL = "https://travquesttravel.com";
const TRUSTED_PRODUCTION_HOSTS = new Set([
  "travquesttravel.com",
  "www.travquesttravel.com",
]);

type OAuthEnvironment = {
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  NEXT_PUBLIC_GOOGLE_CLIENT_ID?: string;
  PUBLIC_GOOGLE_CLIENT_ID?: string;
  NEXT_PUBLIC_APP_URL?: string;
  APP_URL?: string;
};

/**
 * Read application environment variables.
 */
function getOAuthEnvironment(): OAuthEnvironment {
  return {
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI: process.env.GOOGLE_REDIRECT_URI,
    NEXT_PUBLIC_GOOGLE_CLIENT_ID:
      process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID,
    PUBLIC_GOOGLE_CLIENT_ID:
      process.env.PUBLIC_GOOGLE_CLIENT_ID,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    APP_URL: process.env.APP_URL,
  };
}

/**
 * Validate and determine the application origin.
 */
function getSafeOrigin(
  env: OAuthEnvironment,
  req: NextRequest
): string {
  if (
    req.nextUrl.hostname === "localhost" &&
    req.nextUrl.protocol === "http:"
  ) {
    return req.nextUrl.origin;
  }

  if (
    req.nextUrl.protocol === "https:" &&
    TRUSTED_PRODUCTION_HOSTS.has(req.nextUrl.hostname)
  ) {
    return req.nextUrl.origin;
  }

  const configuredOrigin = env.APP_URL || env.NEXT_PUBLIC_APP_URL;

  if (configuredOrigin) {
    const parsed = new URL(configuredOrigin);

    if (
      (parsed.protocol === "https:" &&
        TRUSTED_PRODUCTION_HOSTS.has(parsed.hostname)) ||
      (parsed.hostname === "localhost" &&
        parsed.protocol === "http:")
    ) {
      return parsed.origin;
    }
  }

  return PRODUCTION_URL;
}

/**
 * Validate Google redirect URI.
 */
function getGoogleRedirectUri(
  env: OAuthEnvironment,
  origin: string
): string {
  const callbackPath = "/api/auth/google/callback";
  const configuredUri = env.GOOGLE_REDIRECT_URI;

  if (configuredUri) {
    const configured = new URL(configuredUri);
    const application = new URL(origin);

    if (configured.origin === application.origin) {
      return configured.toString();
    }
  }

  return new URL(callbackPath, origin).toString();
}

/**
 * Accept only internal redirect destinations.
 */
function getSafeRedirectPath(
  state: string | null,
  origin: string
): string {
  if (!state) {
    return "/dashboard";
  }

  if (!state.startsWith("/") || state.startsWith("//")) {
    return "/dashboard";
  }

  try {
    const destination = new URL(state, origin);

    if (destination.origin !== origin) {
      return "/dashboard";
    }

    return (
      destination.pathname +
      destination.search +
      destination.hash
    );
  } catch {
    return "/dashboard";
  }
}

/**
 * Redirect to the login page with an error.
 */
function redirectToLogin(
  origin: string,
  error: string
): NextResponse {
  const url = new URL("/login", origin);

  url.searchParams.set("error", error);

  return NextResponse.redirect(url);
}

/**
 * Google OAuth callback.
 */
export async function GET(req: NextRequest) {
  let origin = PRODUCTION_URL;
  let stage = "initialization";

  try {
    // 1. Read environment variables.
    const env = getOAuthEnvironment();

    origin = getSafeOrigin(env, req);

    const { searchParams } = req.nextUrl;

    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const oauthError = searchParams.get("error");

    const redirectTo = getSafeRedirectPath(state, origin);

    if (oauthError || !code) {
      console.error("Google authorization failed.");

      return redirectToLogin(origin, "oauth_failed");
    }

    // 2. Validate Google credentials.
    stage = "credentials";

    const clientId =
      env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
      env.PUBLIC_GOOGLE_CLIENT_ID;

    const clientSecret = env.GOOGLE_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      console.error("Google OAuth configuration is incomplete.", {
        clientIdPresent: Boolean(clientId),
        clientSecretPresent: Boolean(clientSecret),
      });

      return redirectToLogin(origin, "not_configured");
    }

    // 3. Determine the exact callback URI.
    stage = "redirect_uri";

    const redirectUri = getGoogleRedirectUri(env, origin);

    // 4. Exchange authorization code for tokens.
    stage = "token_exchange";

    const tokenResponse = await fetch(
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

    if (!tokenResponse.ok) {
      console.error("Google token exchange failed.", {
        status: tokenResponse.status,
      });

      return redirectToLogin(
        origin,
        "token_exchange_failed"
      );
    }

    const tokens = await tokenResponse.json() as {
      access_token?: string;
    };

    if (!tokens.access_token) {
      throw new Error("Google did not return an access token.");
    }

    // 5. Retrieve Google user profile.
    stage = "profile";

    const profileResponse = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
        cache: "no-store",
      }
    );

    if (!profileResponse.ok) {
      console.error("Google profile request failed.", {
        status: profileResponse.status,
      });

      return redirectToLogin(origin, "profile_failed");
    }

    const profile = await profileResponse.json() as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };

    if (
      !profile.sub ||
      !profile.email ||
      profile.email_verified !== true
    ) {
      throw new Error(
        "Google profile is incomplete or email is unverified."
      );
    }

    const email = profile.email.trim().toLowerCase();

    // 6. Verify application authorization.
    stage = "authorization";

    const authorized = await isAuthorizedEmail(email);

    if (!authorized) {
      console.info("Google login denied by application authorization.");

      return redirectToLogin(origin, "unauthorized");
    }

    // 7. Resolve user role.
    stage = "role_resolution";

    const role = await resolveRole(email);

    // 8. Create application session.
    stage = "session_creation";

    const session = await createSessionCookie({
      email,
      name: profile.name || email,
      picture: profile.picture,
      role,
      company: DEFAULT_TENANT_COMPANY,
      provider: "google",
    });

    if (!session) {
      throw new Error("Session creation failed.");
    }

    // 9. Redirect authenticated user.
    stage = "response";

    const response = NextResponse.redirect(
      new URL(redirectTo, origin)
    );

    response.cookies.set("session", session, {
      ...SESSION_COOKIE_OPTIONS,
      httpOnly: true,
      secure: origin.startsWith("https://"),
      sameSite: "lax",
      path: "/",
    });

    console.info("Google OAuth completed successfully.");

    return response;

  } catch (error) {
    console.error("Google OAuth callback failed.", {
      stage,
      error:
        error instanceof Error
          ? error.message
          : "Unknown authentication error",
    });

    return redirectToLogin(
      origin,
      "oauth_callback_failed"
    );
  }
}
