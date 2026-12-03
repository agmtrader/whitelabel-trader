import { canonicalIp } from "./security.mjs";
import {
  diagnosticAddress,
  diagnosticFailure,
  ibkrDiagnostic,
} from "./ibkrDiagnostics.mjs";

function localAddress(ip) {
  if (ip === "::1" || /^(?:f[cd]|fe[89ab])/i.test(ip)) return true;
  const [first, second] = ip.split(".").map(Number);
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

export function createIbkrClientIpResolver(
  config,
  { fetchImpl = fetch, now = Date.now } = {},
) {
  let cached;
  let expiresAt = 0;
  let pending;

  return async function resolveClientIp(peer) {
    // This server consumes the SSO token, so hosted sessions must bind to its
    // public egress address rather than the browser/ingress address. Keep the
    // incoming client IP separate for transport checks and rate limiting.
    if (
      !config.production &&
      (!config.resolveLocalIbkrIp || !localAddress(peer))
    ) {
      ibkrDiagnostic("broker_ip_resolved", {
        source: config.ibkrClientIp ? "local_override" : "incoming_address",
        address: diagnosticAddress(peer),
      });
      return peer;
    }
    if (cached && expiresAt > now()) {
      ibkrDiagnostic("broker_ip_resolved", {
        source: "egress_cache",
        cacheAgeMs: now() - (expiresAt - 60_000),
        address: diagnosticAddress(cached),
        matchesIncomingAddress: cached === peer,
      });
      return cached;
    }
    const startedAt = Date.now();
    ibkrDiagnostic("broker_ip_discovery_started", { shared: Boolean(pending) });
    pending ??= (async () => {
      let failureReason = "network";
      let discoveryStatus;
      try {
        const response = await fetchImpl("https://api.ipify.org", {
          signal: AbortSignal.timeout(5_000),
          redirect: "error",
        });
        discoveryStatus = response.status;
        failureReason = "http_status";
        if (!response.ok) throw new Error("Public address unavailable");
        failureReason = "invalid_address";
        const ip = canonicalIp((await response.text()).trim());
        if (!ip || localAddress(ip) || ip === "0.0.0.0" || ip === "::")
          throw new Error("Invalid public address");
        cached = ip;
        expiresAt = now() + 60_000;
        return ip;
      } catch (error) {
        ibkrDiagnostic("broker_ip_discovery_failed", {
          durationMs: Date.now() - startedAt,
          failureReason,
          ...(discoveryStatus ? { discoveryStatus } : {}),
          ...diagnosticFailure(error),
        });
        throw Object.assign(
          new Error("IBKR client public address unavailable"),
          {
            statusCode: 503,
            code: "BROKER_CLIENT_IP_UNAVAILABLE",
          },
        );
      }
    })().finally(() => {
      pending = undefined;
    });
    const ip = await pending;
    ibkrDiagnostic("broker_ip_resolved", {
      source: "egress_discovery",
      durationMs: Date.now() - startedAt,
      address: diagnosticAddress(ip),
      matchesIncomingAddress: ip === peer,
    });
    return ip;
  };
}
