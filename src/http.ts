import crypto from "crypto";
import { intEnv } from "./helpers";

// Felicity cloud API RSA public key used to encrypt the login password before transmission.
export const RSA_PUB = Buffer.from(
  "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGQUFPQ0FROEFNSUlCQ2dLQ0FRRUFuQUpFNjhwaldabXRTZzZaSnM5RgpadWdKWEM2YkJTbHVUVzZtSnR0T0xPYWxqcmRFclZuTTVETk4rWUZ6cEI5cEF5c1RFcmpZMWJuU1Z1RXdRU3dwCnRucVVqaTdDaDJxTWoybiswZUNwOHA2dnRTaDcvdEZyMnVsOG5EUnRrb3N3TEFOQUl3dFVrL0c4NWlwTXBtWTEKVzY0MkxJbW5FSm1Ha2tkZGxiamJqeEpUWldSNWhjL2Q5Y1BXYitBUjc3THhGRnJNaWszYys0NHYxa1FsSVBGUAo2RWpJYk92dC9MdjdmSFdEOUpJL1l6TjR5MWdLN0MvVlFkTkd1aWtReU5nKzVXM3JnOWVjWWY5STV1TEFRd1kKL2h4ZUkzbGJOc0VyZWJxS2UyRWJKOEF3Y05JQzBsREJ6NTNTcTBNTDg5UWFwRXV5M2ZCK3VwdWN0eExVTFZEQwpiTndJREFRQUIKLS0tLS1FTkQgUFVCTElDIEtFWS0tLS0t",
  "base64"
).toString();

/** Default Felicity (Shine app) cloud API host — used when no override is configured. */
export const API_HOST           = Buffer.from("c2hpbmUtYXBpLmZlbGljaXR5c29sYXIuY29t", "base64").toString();
/** European Shine API host. Accounts moved to the EU site can only log in here. */
export const EU_API_HOST        = "shine-api-eu.felicitysolar.com";
/**
 * Fsolar app version this client presents. Since the December 2026 server upgrade, the
 * cloud rejects logins from older app versions ("please update your app").
 */
export const APP_VERSION        = "4.1.13";
export const REQUEST_TIMEOUT_MS = 10_000;

/** Region ("Node" header) the app sends for a base URL: `EU` for the European host, else `INT`. */
export function apiNodeFor(baseUrl: string): "EU" | "INT" {
  return new URL(baseUrl).hostname === EU_API_HOST ? "EU" : "INT";
}
export const TOKEN_TTL_MS       = intEnv("FELICITY_TOKEN_TTL_H", 6) * 3_600_000;

/**
 * Normalises a Felicity API host override into an `https://host[:port]` base URL.
 *
 * Accepts a bare hostname (`shine-api-eu.felicitysolar.com`, optionally with `:port`)
 * or an `https://` URL; a trailing `/` is tolerated. Unset / empty / whitespace-only
 * falls back to {@link API_HOST}, mirroring `intEnv()`'s "unset" handling so a
 * clobbered Docker/add-on env var can never produce `https:///userlogin`.
 *
 * Rejects plain `http://` (the login body carries the RSA-encrypted password and
 * every later request a bearer token), embedded credentials, paths, query strings
 * and fragments — anything else would silently change *where* credentials are sent.
 */
export function resolveApiBaseUrl(raw?: string | null): string {
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return `https://${API_HOST}`;

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try { url = new URL(candidate); }
  catch { throw new Error(`Invalid FELICITY_API_HOST: "${trimmed}"`); }

  if (url.protocol !== "https:")         throw new Error(`Invalid FELICITY_API_HOST: "${trimmed}" — only https is allowed`);
  if (url.username || url.password)     throw new Error(`Invalid FELICITY_API_HOST: "${trimmed}" — credentials are not allowed`);
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error(`Invalid FELICITY_API_HOST: "${trimmed}" — use a host only, without path or query`);
  }
  return url.origin;
}

export async function felicityRequest(
  method:   string,
  urlPath:  string,
  body?:    unknown,
  token?:   string | null,
  baseUrl:  string = resolveApiBaseUrl(process.env.FELICITY_API_HOST),
  headers:  Record<string, string> = {},
): Promise<unknown> {
  const payload = body ? JSON.stringify(body) : undefined;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...headers,
      ...(payload ? { "Content-Type": "application/json" } : {}),
      ...(token   ? { Authorization: `Bearer_${token}` }   : {}),
    },
    body:   payload,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await resp.text();
  try { return JSON.parse(text); }
  catch { throw new Error(`Felicity API returned non-JSON: ${text.slice(0, 120)}`); }
}

