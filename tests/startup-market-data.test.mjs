import assert from "node:assert/strict";
import { test } from "node:test";
import { startHarness } from "./fixtures/trader.mjs";

async function connectedClient(api, name) {
  const previousBase = process.env.EXPO_PUBLIC_TRADER_API_BASE_URL;
  let client;
  try {
    process.env.EXPO_PUBLIC_TRADER_API_BASE_URL = api.base;
    client = await import(`../src/lib/api.ts?${name}`);
  } finally {
    if (previousBase === undefined)
      delete process.env.EXPO_PUBLIC_TRADER_API_BASE_URL;
    else process.env.EXPO_PUBLIC_TRADER_API_BASE_URL = previousBase;
  }
  const challengeId = await client.requestTraderSignIn("alice_ibkr");
  await client.signInToTrader({
    challengeId,
    code: api.inbox.get("owner@example.test"),
  });
  await client.connectBrokerage();
  return client;
}

test("initial watchlist prices load and keep polling through the real client and IBKR adapter without opening an asset", async (t) => {
  const api = await startHarness(t, { realSnapshots: true });
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].instruments.unshift(
    { C: "-1", H: "Stocks" },
    { C: "0" },
    { H: "" },
  );
  const client = await connectedClient(api, "startup-regression");
  const lists = await client.fetchWatchlists();
  assert.equal(lists[0].editable, true);
  const detail = await client.fetchWatchlistDetail(lists[0].id);
  assert.deepEqual(
    detail.instruments.map((row) => row.conid),
    ["265598"],
  );
  for (let poll = 0; poll < 2; poll++) {
    const prices = await client.fetchMarketSnapshots(
      detail.instruments.map((row) => row.conid),
    );
    assert.equal(prices[0].conid, "265598");
    assert.equal(prices[0].lastPrice, 100);
  }
  assert.equal(
    api.calls.some(([, , path]) => path?.includes("/contract/")),
    false,
  );
  assert.equal(
    api.calls.filter(([, , path]) => path === "/iserver/marketdata/snapshot")
      .length,
    3,
  );
  await client.signOutOfTrader();
});

test("an addition to a long Favorites list is first immediately and after reloading, including when adding to another group", async (t) => {
  let clock = Date.now();
  const api = await startHarness(t, {
    realSnapshots: true,
    now: () => clock,
  });
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].instruments = Array.from({ length: 30 }, (_, index) => ({
    C: `provider-metadata-${index}`,
    conid: 1000 + index,
    ticker: `ASSET${index}`,
    name: `Asset ${index}`,
  }));
  state.watchlists.push({
    id: "other",
    name: "Otras",
    readOnly: false,
    instruments: [],
  });
  const client = await connectedClient(api, "saving-regression");
  const added = await client.addWatchlistInstrument("personal", "8314");
  assert.equal(added.watchlist.instruments[0].conid, "8314");
  assert.equal(added.watchlist.instruments.length, 31);
  let reloaded = await client.fetchWatchlistDetail("personal");
  assert.equal(reloaded.instruments[0].conid, "8314");
  assert.deepEqual(
    reloaded.instruments.slice(1).map((item) => item.conid),
    Array.from({ length: 30 }, (_, index) => String(1000 + index)),
  );
  const prices = await client.fetchMarketSnapshots(
    reloaded.instruments.slice(0, 25).map((item) => item.conid),
  );
  assert.equal(prices[0].conid, "8314");
  assert.equal(prices[0].lastPrice, 100);
  await client.addWatchlistInstrument("other", "265598");
  assert.equal(
    (await client.fetchWatchlistDetail("other")).instruments[0].conid,
    "265598",
  );
  reloaded = await client.fetchWatchlistDetail("personal");
  assert.equal(reloaded.instruments[0].conid, "8314");
  assert.equal(reloaded.instruments.length, 31);
  await client.signOutOfTrader();
  clock += 60_001;
  const reconnected = await connectedClient(
    api,
    "reconnected-saving-regression",
  );
  assert.equal(
    (await reconnected.fetchWatchlistDetail("personal")).instruments[0].conid,
    "8314",
  );
  await reconnected.signOutOfTrader();
});

test("Watchlist uses the same conid fix and newest-first saving as Favorites without mixing the groups", async (t) => {
  const api = await startHarness(t);
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].name = "Favorites";
  const favoritesBefore = structuredClone(state.watchlists[0]);
  state.watchlists.push({
    id: "watchlist",
    name: "Watchlist",
    readOnly: false,
    instruments: [
      {
        C: "read-side metadata",
        conid: 123,
        ticker: "OLD",
        name: "Existing asset",
      },
      { H: "Other assets" },
      {
        C: "read-side metadata",
        conid: "456",
        ticker: "OLD2",
        name: "Another asset",
      },
    ],
  });
  const client = await connectedClient(api, "watchlist-destination-regression");
  const lists = await client.fetchWatchlists();
  const destination = lists.find((list) => list.name === "Watchlist");
  assert.equal(destination.editable, true);
  const added = await client.addWatchlistInstrument(destination.id, "8314");
  assert.equal(added.watchlist.name, "Watchlist");
  assert.deepEqual(
    added.watchlist.instruments.map((item) => item.conid),
    ["8314", "123", "456"],
  );
  const reloaded = await client.fetchWatchlistDetail(destination.id);
  assert.deepEqual(
    reloaded.instruments.map((item) => item.conid),
    ["8314", "123", "456"],
  );
  assert.equal(state.watchlists[1].instruments[2].H, "Other assets");
  assert.deepEqual(state.watchlists[0], favoritesBefore);
  assert.equal(
    (await client.addWatchlistInstrument(destination.id, "8314"))
      .alreadyPresent,
    true,
  );
  const writes = api.calls.filter(
    ([, method, path]) => method === "POST" && path === "/iserver/watchlist",
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0][3].id, "watchlist");
  await client.signOutOfTrader();
});
