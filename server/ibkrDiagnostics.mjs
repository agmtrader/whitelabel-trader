import { AsyncLocalStorage } from "node:async_hooks";
import { Buffer } from "node:buffer";
import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";

const context = new AsyncLocalStorage();
const addressKey = randomBytes(32);
const endpoints = new Set([
  "/oauth2/api/v1/token",
  "/gw/api/v1/sso-sessions",
  "/v1/api/iserver/auth/ssodh/init",
  "/v1/api/iserver/accounts",
  "/v1/api/tickle",
  "/v1/api/logout",
]);

export function withIbkrDiagnostics(metadata, operation) {
  return context.run(metadata, operation);
}

export function ibkrDiagnostic(event, metadata = {}) {
  const active = context.getStore();
  if (!active) return;
  console.info(
    JSON.stringify({
      service: "trader-server",
      event,
      ...metadata,
      requestId: active.requestId,
      revision: process.env.K_REVISION || "local",
      processId: process.pid,
      timestamp: new Date().toISOString(),
    }),
  );
}

export function diagnosticAddress(ip) {
  const family = typeof ip === "string" ? isIP(ip) : 0;
  return family
    ? {
        family,
        // Per-process key prevents offline guessing of customer addresses.
        fingerprint: createHmac("sha256", addressKey)
          .update(ip)
          .digest("hex")
          .slice(0, 16),
      }
    : { family: 0 };
}

export function diagnosticFailure(error) {
  const codes = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ENOTFOUND",
    "EAI_AGAIN",
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_SOCKET",
    "CERT_HAS_EXPIRED",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ]);
  const code = error?.cause?.code ?? error?.code;
  return {
    ...(Number.isInteger(error?.statusCode)
      ? { statusCode: error.statusCode }
      : {}),
    failureKind: ["TimeoutError", "AbortError"].includes(error?.name)
      ? "timeout"
      : codes.has(code)
        ? code
        : error instanceof SyntaxError
          ? "invalid_json"
          : "unspecified",
  };
}

export function startIbkrRequest(url, init, queuedAt) {
  if (!context.getStore()) return undefined;
  const endpoint = new URL(url).pathname;
  if (!endpoints.has(endpoint)) return undefined;
  const startedAt = Date.now();
  const headers = new Headers(init.headers);
  const details = {
    endpoint,
    method: init.method || "GET",
    queueMs: startedAt - queuedAt,
    authorizationPresent: headers.has("authorization"),
    cookieSent: headers.has("cookie"),
  };
  ibkrDiagnostic("ibkr_request_started", details);
  return { details, startedAt };
}

// Read a bounded clone only on handshake failures. Never return provider text,
// error messages, JSON values, cookies or authorization headers to the logger.
async function failureCategory(response) {
  const reader = response.clone().body?.getReader();
  if (!reader) return "empty";
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const chunks = [];
        let length = 0;
        while (length < 4096) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = value.subarray(0, 4096 - length);
          chunks.push(chunk);
          length += chunk.length;
        }
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text.trim()) return "empty";
        if (
          /(?:ip|address).{0,60}(?:mismatch|not allowed|invalid|different|restrict)|(?:mismatch|invalid|different).{0,60}(?:ip address|remote ip)/i.test(
            text,
          )
        )
          return "ip_restriction_or_mismatch";
        if (/competing|another.{0,30}session/i.test(text))
          return "competing_session";
        if (/expired|expiration/i.test(text)) return "expired";
        if (/signature|client.assertion|clock.skew|issued.at/i.test(text))
          return "signature_or_assertion";
        if (/(?:invalid|missing|malformed).{0,30}token/i.test(text))
          return "invalid_or_missing_token";
        if (/rate.limit|too many requests|pacing/i.test(text))
          return "rate_limited";
        if (
          /session.{0,40}(?:not found|does not exist|invalid)|no.{0,20}session/i.test(
            text,
          )
        )
          return "missing_or_invalid_session";
        if (
          /unauthori[sz]ed|not authenticated|authentication failed/i.test(text)
        )
          return "unauthorized";
        if (/forbidden|permission|access denied|scope/i.test(text))
          return "access_denied";
        if (/<!doctype|<html/i.test(text)) return "html_error";
        return "unclassified";
      })(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("read_timeout"), 500);
      }),
    ]);
  } catch {
    return "unreadable";
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
  }
}

export async function finishIbkrRequest(attempt, response, error) {
  if (!attempt) return;
  if (error) {
    ibkrDiagnostic("ibkr_request_failed", {
      ...attempt.details,
      durationMs: Date.now() - attempt.startedAt,
      ...diagnosticFailure(error),
    });
    return;
  }
  const date = Date.parse(response.headers.get("date"));
  const type = response.headers.get("content-type") || "";
  ibkrDiagnostic("ibkr_response", {
    ...attempt.details,
    durationMs: Date.now() - attempt.startedAt,
    statusCode: response.status,
    redirected: response.redirected,
    contentType: /json/i.test(type)
      ? "json"
      : /html/i.test(type)
        ? "html"
        : /text/i.test(type)
          ? "text"
          : "other",
    setCookiePresent: response.headers.has("set-cookie"),
    providerRequestIdPresent:
      response.headers.has("x-request-id") ||
      response.headers.has("x-trace-id"),
    ...(Number.isFinite(date)
      ? { providerClockSkewMs: Date.now() - date }
      : {}),
    ...(!response.ok
      ? { failureCategory: await failureCategory(response) }
      : {}),
  });
}
