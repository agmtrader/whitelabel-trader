import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import {
  finishIbkrRequest,
  ibkrDiagnostic,
  startIbkrRequest,
} from "./ibkrDiagnostics.mjs";

import {
  MarketDataField,
  marketDataFieldNameByValue,
} from "./marketDataFields.mjs";

// IBKR's global request budget is shared by every customer on this process.
let globalRequestQueue = Promise.resolve();
let globalLastRequestAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString("base64url");
}

function signJwt(payload, privateKey, keyId) {
  const encodedHeader = base64UrlEncode(
    JSON.stringify({
      typ: "JWT",
      alg: "RS256",
      kid: keyId,
    }),
  );
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(signingInput), privateKey)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

export class IBKRTradingAPI {
  constructor(config) {
    this.baseUrl = config.baseUrl;
    this.privateKey = config.privateKey;
    this.credentials = config.credentials;
    this.fdMasterAccount = config.fdMasterAccount || "I6413690";
    this.currentCredential = this.credentials[this.fdMasterAccount];
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    this.ssoToken = null;
    this.tokenRefreshBufferMs = 300_000;
    this.snapshotPrimedAt = new Map();
    this.snapshotRows = new Map();
    this.snapshotQueue = Promise.resolve();
    this.requestStartQueue = Promise.resolve();
    this.lastRequestAt = 0;
    this.historyActive = 0;
    this.historyWaiters = [];
    this.endpointStarts = new Map();
    this.historyStarts = [];
  }

  async fetchTrading(url, init = {}) {
    const queuedAt = Date.now();
    const path = new URL(url).pathname.replace(/^\/v1\/api/, "");
    const spacing =
      {
        "/iserver/account/orders": 5000,
        "/iserver/account/trades": 5000,
        "/portfolio/accounts": 5000,
        "/tickle": 1000,
        "/pa/performance": 900000,
      }[path] ?? 0;
    const endpointTurn = this.requestStartQueue.then(async () => {
      await sleep(
        Math.max(
          0,
          (this.endpointStarts.get(path) ?? 0) + spacing - Date.now(),
        ),
      );
      if (path === "/iserver/marketdata/history") {
        this.historyStarts = this.historyStarts.filter(
          (time) => Date.now() - time < 60000,
        );
        if (this.historyStarts.length >= 50)
          await sleep(Math.max(0, this.historyStarts[0] + 60000 - Date.now()));
      }
      const slot = globalRequestQueue.then(async () => {
        await sleep(Math.max(0, globalLastRequestAt + 150 - Date.now()));
        globalLastRequestAt = Date.now();
      });
      globalRequestQueue = slot.catch(() => undefined);
      await slot;
      this.endpointStarts.set(path, Date.now());
      if (path === "/iserver/marketdata/history")
        this.historyStarts.push(Date.now());
    });
    this.requestStartQueue = endpointTurn.catch(() => undefined);
    await endpointTurn;
    const diagnostic = startIbkrRequest(url, init, queuedAt);
    try {
      const response = await fetch(url, {
        ...init,
        signal: init.signal || AbortSignal.timeout(25_000),
      });
      await finishIbkrRequest(diagnostic, response);
      return response;
    } catch (caught) {
      await finishIbkrRequest(diagnostic, undefined, caught);
      const timedOut = ["TimeoutError", "AbortError"].includes(caught?.name);
      const code = caught?.cause?.code;
      throw Object.assign(
        new Error(
          timedOut
            ? "IBKR request timed out after 25 seconds"
            : `IBKR connection failed${code ? ` (${code})` : ""}`,
        ),
        { statusCode: timedOut ? 504 : 502 },
      );
    }
  }

  // Order operations must never enter requestIserverJson's priming/retry path.
  async brokerRequest(method, path, body) {
    const response = await this.fetchTrading(`${this.baseUrl}/v1/api${path}`, {
      method,
      headers: this.requireSsoHeaders(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw Object.assign(new Error("Broker request failed"), {
        statusCode: response.status,
      });
    const content = await response.text();
    return content ? JSON.parse(content) : null;
  }

  async selectTradingAccount(accountId) {
    const accounts = await this.getBrokerageAccounts();
    if (!accounts.accounts.includes(accountId))
      throw Object.assign(new Error("ACCOUNT_MISMATCH"), {
        statusCode: 403,
        code: "ACCOUNT_MISMATCH",
      });
    if (
      this.providerSelectedAccount === accountId ||
      (accounts.accounts.length === 1 && accounts.accounts[0] === accountId)
    )
      return;
    const result = await this.brokerRequest("POST", "/iserver/account", {
      acctId: accountId,
    });
    if (result?.set !== true || result?.acctId !== accountId)
      throw Object.assign(new Error("ACCOUNT_MISMATCH"), {
        statusCode: 403,
        code: "ACCOUNT_MISMATCH",
      });
  }

  async getOrderSnapshot() {
    // The first response is preflight only, including when it contains [].
    if (!this.ordersPrimed) {
      await this.brokerRequest("GET", "/iserver/account/orders?force=true");
      this.ordersPrimed = true;
    }
    return this.brokerRequest("GET", "/iserver/account/orders");
  }

  resolveCredential(masterAccount = this.fdMasterAccount) {
    const normalized = String(masterAccount || this.fdMasterAccount)
      .trim()
      .toUpperCase();
    const credential = this.credentials[normalized];
    if (!credential) {
      throw new Error(
        `Invalid master_account: ${masterAccount}. Expected one of: ${Object.keys(this.credentials).join(", ")}`,
      );
    }
    this.currentCredential = credential;
    this.accessToken = null;
    this.accessTokenExpiresAt = 0;
    return credential;
  }

  buildClientAssertion() {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(
      {
        iss: this.currentCredential.clientId,
        sub: this.currentCredential.clientId,
        aud: `${this.baseUrl}/oauth2/api/v1/token`,
        exp: now + 20,
        iat: now - 10,
      },
      this.privateKey,
      this.currentCredential.keyId,
    );
  }

  signRequest(body) {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(
      {
        ...body,
        iss: this.currentCredential.clientId,
        exp: now + 1000,
        iat: now,
      },
      this.privateKey,
      this.currentCredential.keyId,
    );
  }

  async getBearerToken() {
    const now = Date.now();
    if (
      this.accessToken &&
      now < this.accessTokenExpiresAt - this.tokenRefreshBufferMs
    ) {
      return this.accessToken;
    }

    const payload = new URLSearchParams({
      grant_type: "client_credentials",
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: this.buildClientAssertion(),
      scope: "sso-sessions.write",
    });

    const response = await this.fetchTrading(
      `${this.baseUrl}/oauth2/api/v1/token`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: payload,
      },
    );

    if (!response.ok) {
      throw Object.assign(
        new Error(`Token request failed with ${response.status}`),
        { statusCode: response.status },
      );
    }

    const data = await response.json();
    ibkrDiagnostic("ibkr_oauth_token_checked", {
      tokenPresent:
        typeof data?.access_token === "string" && Boolean(data.access_token),
      lifetimeValid:
        Number.isFinite(Number(data?.expires_in)) &&
        Number(data.expires_in) > 0,
    });
    if (
      typeof data?.access_token !== "string" ||
      !data.access_token ||
      !Number.isFinite(Number(data.expires_in)) ||
      Number(data.expires_in) <= 0
    ) {
      throw Object.assign(new Error("Invalid IBKR token response"), {
        statusCode: 502,
      });
    }
    this.accessToken = data.access_token;
    this.accessTokenExpiresAt = now + Number(data.expires_in || 0) * 1000;
    return this.accessToken;
  }

  requireSsoHeaders(contentType = "application/json") {
    if (!this.ssoToken) {
      throw new Error("No SSO token found");
    }

    const headers = {
      Authorization: `Bearer ${this.ssoToken}`,
    };
    if (contentType) {
      headers["Content-Type"] = contentType;
    }
    return headers;
  }

  async createSsoSession(credential, ip) {
    this.resolveCredential();
    const token = await this.getBearerToken();
    const signedPayload = this.signRequest({ credential, ip });
    const response = await this.fetchTrading(
      `${this.baseUrl}/gw/api/v1/sso-sessions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/jwt",
        },
        body: signedPayload,
      },
    );

    if (!response.ok) {
      throw Object.assign(
        new Error(`SSO session creation failed with ${response.status}`),
        { statusCode: response.status },
      );
    }

    const data = await response.json();
    ibkrDiagnostic("ibkr_sso_token_checked", {
      tokenPresent:
        typeof data?.access_token === "string" && Boolean(data.access_token),
      ...(typeof data?.active === "boolean" ? { active: data.active } : {}),
    });
    if (typeof data?.access_token !== "string" || !data.access_token) {
      throw Object.assign(new Error("Invalid IBKR SSO response"), {
        statusCode: 502,
      });
    }
    this.ssoToken = data.access_token;
    return data;
  }

  async initializeBrokerageSession() {
    this.resolveCredential();
    const response = await this.fetchTrading(
      `${this.baseUrl}/v1/api/iserver/auth/ssodh/init`,
      {
        method: "POST",
        headers: this.requireSsoHeaders(),
        body: JSON.stringify({
          publish: true,
          compete: true,
        }),
      },
    );

    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Brokerage session init failed with ${response.status}: ${await response.text()}`,
        ),
        { statusCode: response.status },
      );
    }

    const result = await response.json();
    ibkrDiagnostic("ibkr_initialization_checked", {
      authenticated: result?.authenticated === true,
      connected: result?.connected === true,
      competing: result?.competing === true,
      ...(typeof result?.established === "boolean"
        ? { established: result.established }
        : {}),
    });
    await sleep(2000);
    await this.getBrokerageAccounts();
    this.snapshotPrimedAt.clear();
    this.snapshotRows.clear();
    return result;
  }

  async logout() {
    this.resolveCredential();
    const response = await this.fetchTrading(`${this.baseUrl}/v1/api/logout`, {
      method: "POST",
      headers: this.requireSsoHeaders(),
    });

    if (!response.ok) {
      throw Object.assign(new Error(`Logout failed with ${response.status}`), {
        statusCode: response.status,
      });
    }

    return response.json();
  }

  async getBrokerageAccounts() {
    this.resolveCredential();
    const url = `${this.baseUrl}/v1/api/iserver/accounts`;
    const headers = this.requireSsoHeaders();
    let payload = null;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await this.fetchTrading(url, { headers });
      if (!response.ok) {
        throw Object.assign(
          new Error(
            `Brokerage accounts failed with ${response.status}: ${await response.text()}`,
          ),
          { statusCode: response.status },
        );
      }

      payload = await response.json();
      const hasShape =
        payload &&
        typeof payload === "object" &&
        Array.isArray(payload.accounts) &&
        payload.selectedAccount &&
        payload.aliases &&
        typeof payload.aliases === "object";

      if (hasShape) {
        break;
      }

      if (attempt < 3) {
        await sleep(500);
      }
    }

    if (!payload || typeof payload !== "object") {
      throw new Error(`Invalid accounts payload type: ${typeof payload}`);
    }

    if (!Array.isArray(payload.accounts)) {
      payload.accounts = [];
    }
    this.providerSelectedAccount = payload.selectedAccount;
    if (!payload.selectedAccount && payload.accounts.length > 0) {
      payload.selectedAccount = payload.accounts[0];
    }
    if (!payload.aliases || typeof payload.aliases !== "object") {
      payload.aliases = {};
    }
    for (const accountId of payload.accounts) {
      if (!payload.aliases[accountId]) {
        payload.aliases[accountId] = accountId;
      }
    }

    if (!payload.accounts.length || !payload.selectedAccount) {
      throw new Error(
        `Incomplete accounts payload after retry: ${JSON.stringify(payload)}`,
      );
    }

    return payload;
  }

  async primeIserverSession(reason) {
    return this.getBrokerageAccounts(reason);
  }

  async requestIserverJson(method, url, { reason, headers, ...init } = {}) {
    await this.primeIserverSession(reason);
    let response = await this.fetchTrading(url, { method, headers, ...init });

    const bodyText = await response.text();
    const shouldRetry =
      [410, 500].includes(response.status) &&
      (response.status === 410 ||
        bodyText.includes("Please query /accounts first"));

    if (shouldRetry) {
      await this.primeIserverSession(`${reason} retry`);
      response = await this.fetchTrading(url, { method, headers, ...init });
      const retryText = await response.text();
      if (!response.ok) {
        throw Object.assign(
          new Error(
            `IBKR request failed with ${response.status}: ${retryText}`,
          ),
          { statusCode: response.status },
        );
      }
      return retryText ? JSON.parse(retryText) : null;
    }

    if (!response.ok) {
      throw Object.assign(
        new Error(`IBKR request failed with ${response.status}: ${bodyText}`),
        { statusCode: response.status },
      );
    }

    return bodyText ? JSON.parse(bodyText) : null;
  }

  async getAllWatchlists() {
    this.resolveCredential();
    return this.requestIserverJson(
      "GET",
      `${this.baseUrl}/v1/api/iserver/watchlists`,
      {
        reason: "get_all_watchlists",
        headers: this.requireSsoHeaders(),
      },
    );
  }

  async getWatchlistInformation(watchlistId) {
    this.resolveCredential();
    return this.requestIserverJson(
      "GET",
      `${this.baseUrl}/v1/api/iserver/watchlist?id=${encodeURIComponent(watchlistId)}`,
      {
        reason: `get_watchlist_information id=${watchlistId}`,
        headers: this.requireSsoHeaders(),
      },
    );
  }

  async saveWatchlist({ id, name, rows }) {
    // Deliberately bypass requestIserverJson: writes must not be replayed by
    // its session-priming retry path.
    return this.brokerRequest("POST", "/iserver/watchlist", { id, name, rows });
  }

  async getMarketDataSnapshot(conids) {
    const run = this.snapshotQueue.then(() =>
      this.readMarketDataSnapshot(conids),
    );
    this.snapshotQueue = run.catch(() => undefined);
    return run;
  }

  async readMarketDataSnapshot(conids) {
    const ids = [
      ...new Set(
        String(conids)
          .split(",")
          .map((id) => id.trim()),
      ),
    ];
    if (
      !ids.length ||
      ids.length > 1000 ||
      ids.some(
        (id) => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)),
      )
    ) {
      throw Object.assign(
        new Error("Snapshots require 1–1000 numeric contract IDs"),
        { statusCode: 400 },
      );
    }
    const rows = [];
    for (let offset = 0; offset < ids.length; offset += 100)
      rows.push(
        ...(await this.readMarketDataSnapshotBatch(
          ids.slice(offset, offset + 100),
          ids,
        )),
      );
    return rows;
  }

  async readMarketDataSnapshotBatch(ids, visibleIds) {
    this.resolveCredential();
    const desiredFields = [
      MarketDataField.SYMBOL,
      MarketDataField.COMPANY_NAME,
      MarketDataField.CONID_EXCHANGE,
      MarketDataField.SECTYPE,
      MarketDataField.TEXT,
      MarketDataField.CONTRACT_DESCRIPTION_1,
      MarketDataField.CONTRACT_DESCRIPTION_2,
      MarketDataField.BID_PRICE,
      MarketDataField.BID_SIZE,
      MarketDataField.ASK_PRICE,
      MarketDataField.ASK_SIZE,
      MarketDataField.LAST_PRICE,
      MarketDataField.CHANGE,
      MarketDataField.CHANGE_PERCENT,
      MarketDataField.BID_YIELD,
      MarketDataField.ASK_YIELD,
      MarketDataField.LAST_YIELD,
      MarketDataField.AVG_PRICE,
      MarketDataField.DAILY_PNL,
      MarketDataField.FORMATTED_POSITION,
      MarketDataField.CATEGORY,
      MarketDataField.INDUSTRY,
      MarketDataField.RATINGS,
      MarketDataField.ISSUE_DATE,
      MarketDataField.REGULAR_EXPIRY,
      MarketDataField.LAST_TRADING_DATE,
      MarketDataField.LISTING_EXCHANGE,
      MarketDataField.MARKET_DATA_AVAILABILITY,
      MarketDataField.OPEN,
      MarketDataField.HIGH,
      MarketDataField.LOW,
      MarketDataField.VOLUME_LONG,
      MarketDataField.MARKET_CAP,
      MarketDataField.PE_RATIO,
      MarketDataField.DIVIDEND_YIELD_PERCENT,
      MarketDataField.FIFTY_TWO_WEEK_HIGH,
      MarketDataField.FIFTY_TWO_WEEK_LOW,
      MarketDataField.BOND_TYPE,
      MarketDataField.BOND_STATE_CODE,
    ];

    const headers = this.requireSsoHeaders();

    const url = `${this.baseUrl}/v1/api/iserver/marketdata/snapshot?conids=${ids.join(",")}`;
    for (const id of [...this.snapshotPrimedAt.keys()].filter(
      (id) => !visibleIds.includes(id),
    )) {
      const response = await this.fetchTrading(
        `${this.baseUrl}/v1/api/iserver/marketdata/unsubscribe`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ conid: Number(id) }),
        },
      );
      if (!response.ok)
        throw Object.assign(
          new Error(`Market data unsubscribe failed with ${response.status}`),
          { statusCode: response.status },
        );
      this.snapshotPrimedAt.delete(id);
      this.snapshotRows.delete(id);
    }
    const unprimed = ids.filter(
      (id) => Date.now() - (this.snapshotPrimedAt.get(id) || 0) > 600_000,
    );
    const merge = (rows) => {
      for (const entry of Array.isArray(rows) ? rows : []) {
        const id = String(entry.conid ?? entry.conidEx ?? "").split("@")[0];
        if (ids.includes(id))
          this.snapshotRows.set(id, { ...this.snapshotRows.get(id), ...entry });
      }
    };
    if (unprimed.length) {
      const primeUrl = `${this.baseUrl}/v1/api/iserver/marketdata/snapshot?conids=${unprimed.join(",")}&fields=${desiredFields.join(",")}`;
      const firstResponse = await this.fetchTrading(primeUrl, {
        headers,
        signal: AbortSignal.timeout(25_000),
      });
      if (!firstResponse.ok) {
        throw Object.assign(
          new Error(
            `Market snapshot preflight failed with ${firstResponse.status}: ${await firstResponse.text()}`,
          ),
          { statusCode: firstResponse.status },
        );
      }
      merge(await firstResponse.json());
      unprimed.forEach((id) => this.snapshotPrimedAt.set(id, Date.now()));
      await sleep(250);
    }

    const response = await this.fetchTrading(url, {
      headers,
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Market snapshot failed with ${response.status}: ${await response.text()}`,
        ),
        { statusCode: response.status },
      );
    }

    merge(await response.json());
    const translate = (entry) => {
      const mapped = {};
      for (const [key, value] of Object.entries(entry)) {
        mapped[marketDataFieldNameByValue[key] || key] = value;
      }
      return mapped;
    };

    return ids.map((id) =>
      translate(this.snapshotRows.get(id) || { conid: id }),
    );
  }

  async getHistoricalMarketData(conid, period, bar) {
    if (
      !/^\d+$/.test(String(conid)) ||
      !/^\d+(min|h|d|w|m|y)$/.test(period) ||
      !/^\d+(S|min|h|d|w|m)$/.test(bar)
    ) {
      throw Object.assign(
        new Error("Invalid historical data contract, period, or bar"),
        { statusCode: 400 },
      );
    }
    if (this.historyActive >= 5)
      await new Promise((resolve) => this.historyWaiters.push(resolve));
    else this.historyActive++;
    try {
      return await this.readHistoricalMarketData(conid, period, bar);
    } finally {
      const next = this.historyWaiters.shift();
      if (next) next();
      else this.historyActive--;
    }
  }

  async readHistoricalMarketData(conid, period, bar) {
    this.resolveCredential();
    const url = new URL(`${this.baseUrl}/v1/api/iserver/marketdata/history`);
    url.searchParams.set("conid", conid);
    url.searchParams.set("period", period);
    url.searchParams.set("bar", bar);
    url.searchParams.set("outsideRth", "true");

    const response = await this.fetchTrading(url, {
      headers: this.requireSsoHeaders(null),
    });
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Historical market data failed with ${response.status}: ${await response.text()}`,
        ),
        { statusCode: response.status },
      );
    }
    return response.json();
  }

  async getPortfolioAnalystPerformance(acctIds, freq) {
    this.resolveCredential();
    const response = await this.fetchTrading(
      `${this.baseUrl}/v1/api/pa/performance`,
      {
        method: "POST",
        headers: this.requireSsoHeaders(),
        body: JSON.stringify({
          acctIds: acctIds || [],
          freq,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Portfolio analyst failed with ${response.status}: ${await response.text()}`,
      );
    }
    return response.json();
  }

  async getContractInfo(conid) {
    this.resolveCredential();
    const response = await this.fetchTrading(
      `${this.baseUrl}/v1/api/iserver/contract/${encodeURIComponent(conid)}/info`,
      {
        headers: this.requireSsoHeaders(),
      },
    );
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Contract info failed with ${response.status}: ${await response.text()}`,
        ),
        { statusCode: response.status },
      );
    }
    return response.json();
  }

  async getOpenOrders() {
    this.resolveCredential();
    return this.requestIserverJson(
      "GET",
      `${this.baseUrl}/v1/api/iserver/account/orders`,
      {
        reason: "get_open_orders",
        headers: this.requireSsoHeaders(),
      },
    );
  }

  async tickle() {
    const response = await this.fetchTrading(`${this.baseUrl}/v1/api/tickle`, {
      method: "POST",
      headers: this.requireSsoHeaders(),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok)
      throw Object.assign(
        new Error(`Session status failed with ${response.status}`),
        { statusCode: response.status },
      );
    const data = await response.json();
    const status = data.iserver?.authStatus;
    return {
      authenticated: status?.authenticated === true,
      connected: status?.connected === true,
      competing: status?.competing === true,
      ...(typeof status?.established === "boolean"
        ? { established: status.established }
        : {}),
    };
  }

  async searchSecurities(symbol, secType = "STK", name = false) {
    this.resolveCredential();
    const response = await this.fetchTrading(
      `${this.baseUrl}/v1/api/iserver/secdef/search`,
      {
        method: "POST",
        headers: this.requireSsoHeaders(),
        body: JSON.stringify({
          symbol,
          secType,
          name,
        }),
      },
    );
    if (!response.ok) {
      throw Object.assign(
        new Error(
          `Security search failed with ${response.status}: ${await response.text()}`,
        ),
        { statusCode: response.status },
      );
    }
    return response.json();
  }
}
