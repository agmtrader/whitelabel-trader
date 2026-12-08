import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addWatchlistInstrument,
  watchlistSummaries,
} from "../server/watchlists.mjs";
import { startHarness } from "./fixtures/trader.mjs";

const endpoint = "/accounts/ibkr/watchlist/instruments";
const body = { watchlistId: "personal", conid: "8314" };
const writes = (api) =>
  api.calls.filter(
    ([, method, path]) => method === "POST" && path === "/iserver/watchlist",
  );

test("watchlist editing is available without environment or feature configuration", async (t) => {
  const api = await startHarness(t);
  const token = await api.signIn();
  const lists = await (
    await api.request("/accounts/ibkr/watchlists", { token })
  ).json();
  assert.equal(lists[0].editable, true);
  const response = await api.request(endpoint, { token, body });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.alreadyPresent, false);
  assert.equal(result.watchlist.instruments[0].C, body.conid);
  assert.equal(writes(api).length, 1);
});

test("adding through the real route preserves contracts and blank rows, then returns the provider readback", async (t) => {
  const api = await startHarness(t);
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].instruments.push(
    { H: "" },
    { conid: 123, ticker: "OLD", name: "Existing asset" },
  );
  const token = await api.signIn();
  const response = await api.request(endpoint, { token, body });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.alreadyPresent, false);
  assert.deepEqual(
    result.watchlist.instruments.map((row) =>
      String(row.C ?? row.conid ?? row.H),
    ),
    ["8314", "265598", "", "123"],
  );
  assert.deepEqual(
    writes(api).map((row) => row[3]),
    [
      {
        id: "personal",
        name: "Favoritos",
        rows: [{ C: "8314" }, { C: "265598" }, { H: "" }, { C: "123" }],
      },
    ],
  );
  assert.equal(api.calls.at(-1)[1], "GET");
  assert.equal(api.calls.at(-1)[2], "/iserver/watchlist");
  assert.equal(
    JSON.stringify(result).includes("fixture-provider-token"),
    false,
  );
});

test("duplicate and concurrent additions are idempotent and keep both different additions", async (t) => {
  const api = await startHarness(t);
  const token = await api.signIn();
  const responses = await Promise.all([
    api.request(endpoint, { token, body }),
    api.request(endpoint, { token, body }),
    api.request(endpoint, { token, body: { ...body, conid: "123" } }),
  ]);
  assert.ok(responses.every((row) => row.status === 200));
  const results = await Promise.all(responses.map((row) => row.json()));
  assert.equal(results.filter((row) => row.alreadyPresent).length, 1);
  assert.equal(writes(api).length, 2);
  assert.deepEqual(
    api.states.get("alice_ibkr").watchlists[0].instruments.map((row) => row.C),
    ["123", "8314", "265598"],
  );
});

test("only owned editable user lists can be changed; the client cannot grant write access", async (t) => {
  const api = await startHarness(t);
  const state = api.states.get("alice_ibkr");
  state.watchlists.push({
    id: "locked",
    name: "Locked",
    readOnly: true,
    instruments: [],
  });
  state.systemWatchlists.push({
    id: "system",
    name: "System",
    readOnly: false,
    editable: true,
    instruments: [],
  });
  api.states.get("bob_ibkr").watchlists[0].id = "bob-list";
  const token = await api.signIn();
  const lists = await (
    await api.request("/accounts/ibkr/watchlists", { token })
  ).json();
  assert.deepEqual(
    lists.map(({ id, editable }) => [id, editable]),
    [
      ["personal", true],
      ["locked", false],
      ["system", false],
    ],
  );
  assert.equal((await api.request(endpoint, { body })).status, 401);
  for (const watchlistId of ["locked", "system", "bob-list"])
    assert.equal(
      (await api.request(endpoint, { token, body: { ...body, watchlistId } }))
        .status,
      403,
    );
  assert.equal(writes(api).length, 0);
});

test("invalid payloads and account/query overrides never reach the provider mutation", async (t) => {
  const api = await startHarness(t);
  const token = await api.signIn();
  for (const invalid of [
    null,
    [],
    {},
    { ...body, accountId: "DU22222" },
    { ...body, rows: [] },
    ...["0", "-1", "1.5", "1e3", "9007199254740993", 8314, null].map(
      (conid) => ({ ...body, conid }),
    ),
  ])
    assert.equal(
      (await api.request(endpoint, { token, body: invalid })).status,
      400,
    );
  assert.equal(
    (await api.request(endpoint + "?accountId=DU22222", { token, body }))
      .status,
    400,
  );
  assert.equal(writes(api).length, 0);
});

test("unrecognized headers and mismatched provider details cannot truncate a list", async (t) => {
  const api = await startHarness(t);
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].instruments.push({
    C: "unrecognized",
    H: "Sector header",
  });
  const token = await api.signIn();
  const response = await api.request(endpoint, { token, body });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).code, "WATCHLIST_UNSUPPORTED");
  assert.equal(writes(api).length, 0);
  await assert.rejects(
    addWatchlistInstrument(
      {
        getAllWatchlists: async () => ({
          data: { user_lists: [{ id: "personal" }] },
        }),
        getWatchlistInformation: async () => ({
          id: "another-list",
          name: "Wrong",
          instruments: [],
        }),
      },
      body,
    ),
    { code: "BROKER_DATA_UNAVAILABLE" },
  );
});

test("named headers and explicit header placeholders survive adding an asset in their original order", async (t) => {
  const api = await startHarness(t);
  const state = api.states.get("alice_ibkr");
  state.watchlists[0].instruments = [
    { C: -1, H: "Acciones favoritas" },
    { C: "265598", ticker: "AAPL", name: "Apple" },
    { conid: 0, H: "" },
    { H: "Bonos y fondos" },
    { C: 123, conid: "123", ticker: "OLD", name: "Existing" },
    { C: "-1", H: "  Mis otras inversiones  " },
  ];
  const token = await api.signIn();
  const response = await api.request(endpoint, { token, body });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.watchlist.instruments[0].C, "8314");
  const expected = [
    { C: "8314" },
    { H: "Acciones favoritas" },
    { C: "265598" },
    { H: "" },
    { H: "Bonos y fondos" },
    { C: "123" },
    { H: "  Mis otras inversiones  " },
  ];
  assert.deepEqual(writes(api)[0][3].rows, expected);
  assert.deepEqual(
    result.watchlist.instruments
      .filter((row) => row.H !== undefined)
      .map((row) => row.H),
    ["Acciones favoritas", "", "Bonos y fondos", "  Mis otras inversiones  "],
  );
  assert.equal(writes(api).length, 1);
});

test("conflicting or implicit header rows are rejected with structural diagnostics and no write", async () => {
  for (const row of [
    { C: "8314", conid: "265598" },
    { C: "8314", H: "Stocks" },
    { C: 0, name: "Unconfirmed header representation" },
    { H: 12 },
    { C: [-1], H: "Stocks" },
    { C: { toString: "invalid" }, H: "Stocks" },
  ]) {
    await assert.rejects(
      addWatchlistInstrument(
        {
          getAllWatchlists: async () => ({
            data: { user_lists: [{ id: "personal" }] },
          }),
          getWatchlistInformation: async () => ({
            id: "personal",
            name: "Personal",
            instruments: [row],
          }),
          saveWatchlist: async () => {
            assert.fail("Ambiguous rows must not reach the writer");
          },
        },
        body,
      ),
      (error) => {
        assert.equal(error.code, "WATCHLIST_UNSUPPORTED");
        assert.equal(typeof error.watchlistRowShape.C, "string");
        assert.equal(
          JSON.stringify(error.watchlistRowShape).includes(
            "Unconfirmed header representation",
          ),
          false,
        );
        return true;
      },
    );
  }
});

test("a textual C field does not override the explicit numeric conid when saving or checking duplicates", async () => {
  let detail = {
    id: "personal",
    name: "Favorites",
    instruments: [
      {
        C: "provider display metadata",
        conid: 265598,
        ticker: "AAPL",
        name: "Apple",
      },
      { H: "Other assets" },
      {
        C: "another non-ID value",
        conid: "123",
        ticker: "OLD",
        name: "Existing",
      },
    ],
  };
  const posts = [];
  const client = {
    getAllWatchlists: async () => ({
      data: { user_lists: [{ id: "personal" }] },
    }),
    getWatchlistInformation: async () => detail,
    saveWatchlist: async (payload) => {
      posts.push(payload);
      detail = {
        ...detail,
        instruments: [
          {
            C: "provider display metadata",
            conid: 8314,
            ticker: "IBM",
            name: "IBM",
          },
          ...detail.instruments,
        ],
      };
    },
  };
  const result = await addWatchlistInstrument(client, body);
  assert.equal(result.alreadyPresent, false);
  assert.deepEqual(posts[0].rows, [
    { C: "8314" },
    { C: "265598" },
    { H: "Other assets" },
    { C: "123" },
  ]);
  assert.equal(result.watchlist.instruments[1].conid, 265598);
  assert.equal(
    (await addWatchlistInstrument(client, body)).alreadyPresent,
    true,
  );
  assert.equal(posts.length, 1);
});

test("a provider response that loses or changes a header cannot confirm an addition", async () => {
  let reads = 0;
  await assert.rejects(
    addWatchlistInstrument(
      {
        getAllWatchlists: async () => ({
          data: { user_lists: [{ id: "personal" }] },
        }),
        getWatchlistInformation: async () => ({
          id: "personal",
          name: "Personal",
          instruments:
            ++reads === 1
              ? [{ H: "Stocks" }, { C: "265598" }]
              : [{ C: "8314" }, { H: "" }, { C: "265598" }],
        }),
        saveWatchlist: async () => {},
      },
      body,
    ),
    { code: "WATCHLIST_UPDATE_UNCONFIRMED" },
  );
});

test("a write timeout is reconciled by reading, never by replaying the POST", async (t) => {
  const api = await startHarness(t, {
    state: { watchlistTimeoutAfterWrite: true },
  });
  const token = await api.signIn();
  const response = await api.request(endpoint, { token, body });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).alreadyPresent, false);
  assert.equal(writes(api).length, 1);
});

test("a rejected or ignored write is never reported as success and keeps provider details private", async (t) => {
  for (const state of [
    { watchlistWriteStatus: 400 },
    { ignoreWatchlistWrite: true },
  ]) {
    await t.test(JSON.stringify(state), async (t) => {
      const api = await startHarness(t, {
        state,
      });
      const token = await api.signIn();
      const response = await api.request(endpoint, { token, body });
      assert.equal(response.status, 502);
      const result = await response.json();
      assert.equal(result.code, "WATCHLIST_UPDATE_UNCONFIRMED");
      assert.equal(
        JSON.stringify(result).includes("private provider detail"),
        false,
      );
      assert.equal(writes(api).length, 1);
      assert.equal(
        api.states.get("alice_ibkr").watchlists[0].instruments.length,
        1,
      );
    });
  }
});

test("watchlist classification fails closed for legacy arrays and ambiguous read-only flags", () => {
  assert.equal(
    watchlistSummaries([{ id: "legacy", editable: true, readOnly: false }])[0]
      .editable,
    false,
  );
  assert.equal(
    watchlistSummaries({
      data: { user_lists: [{ id: "ambiguous", read_only: "true" }] },
    })[0].editable,
    false,
  );
});

test("logout during the initial list read prevents the provider write", async (t) => {
  const api = await startHarness(t);
  const token = await api.signIn();
  const state = api.states.get("alice_ibkr");
  const started = Promise.withResolvers();
  const held = Promise.withResolvers();
  state.beforeWatchlistRead = async () => {
    started.resolve();
    await held.promise;
  };
  const pending = api.request(endpoint, { token, body });
  await started.promise;
  try {
    assert.equal(
      (await api.request("/auth/session", { token, method: "DELETE" })).status,
      204,
    );
  } finally {
    held.resolve();
  }
  assert.equal((await pending).status, 401);
  assert.equal(writes(api).length, 0);
});

test("a readback that loses existing assets cannot confirm a successful update", async () => {
  let reads = 0;
  let writes = 0;
  await assert.rejects(
    addWatchlistInstrument(
      {
        getAllWatchlists: async () => ({
          data: { user_lists: [{ id: "personal" }] },
        }),
        getWatchlistInformation: async () => ({
          id: "personal",
          name: "Personal",
          instruments: ++reads === 1 ? [{ C: "265598" }] : [{ C: "8314" }],
        }),
        saveWatchlist: async () => {
          writes++;
        },
      },
      body,
    ),
    { code: "WATCHLIST_UPDATE_UNCONFIRMED" },
  );
  assert.equal(writes, 1);
});

test("a header mixed with a contract row is rejected without discarding its meaning", async () => {
  await assert.rejects(
    addWatchlistInstrument(
      {
        getAllWatchlists: async () => ({
          data: { user_lists: [{ id: "personal" }] },
        }),
        getWatchlistInformation: async () => ({
          id: "personal",
          name: "Personal",
          instruments: [{ C: "265598", H: "Stocks" }],
        }),
        saveWatchlist: async () => {
          assert.fail("Must not overwrite a header");
        },
      },
      body,
    ),
    { code: "WATCHLIST_UNSUPPORTED" },
  );
});
