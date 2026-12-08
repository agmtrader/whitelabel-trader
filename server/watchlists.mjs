import { unavailable } from "./portfolio.mjs";

const listId = (row) =>
  String(row?.id ?? row?.watchlistId ?? row?.watchlist_id ?? "");
const readOnly = (row) =>
  [row?.readOnly, row?.read_only].some(
    (value) => value != null && value !== false,
  );
const validContract = (value) =>
  typeof value === "string" &&
  /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value));

function unsupportedRow(row) {
  const kind = (value) => {
    if (value == null || value === "") return "absent";
    if (!["string", "number"].includes(typeof value)) return typeof value;
    if (validContract(String(value))) return "contract";
    if (["-1", "0"].includes(String(value))) return "placeholder";
    return typeof value;
  };
  return Object.assign(unavailable("WATCHLIST_UNSUPPORTED", 422), {
    watchlistRowShape: {
      C: kind(row?.C),
      conid: kind(row?.conid),
      H: row?.H == null ? "absent" : typeof row.H,
      name: row?.name == null ? "absent" : typeof row.name,
      ticker: row?.ticker == null ? "absent" : typeof row.ticker,
    },
  });
}

export function watchlistSummaries(payload) {
  // Keep system/unknown lists readable, but never infer write access from an
  // absent read_only flag. Only IBKR's user_lists category can be editable.
  const groups = Array.isArray(payload)
    ? [[payload, false]]
    : [
        [payload?.data?.user_lists, true],
        [payload?.data?.system_lists, false],
      ];
  return groups.flatMap(([rows, userList]) =>
    (Array.isArray(rows) ? rows : []).map((row) => ({
      ...row,
      editable: userList && !readOnly(row),
    })),
  );
}

function detailRows(detail, id) {
  if (
    listId(detail) !== id ||
    typeof detail?.name !== "string" ||
    !detail.name.trim() ||
    !Array.isArray(detail.instruments)
  )
    throw unavailable();
  return detail.instruments.map((row) => {
    const values = [row?.C, row?.conid].filter(
      (value) => value != null && value !== "",
    );
    if (values.some((value) => !["string", "number"].includes(typeof value)))
      throw unsupportedRow(row);
    const ids = values.map(String);
    const explicitConid = String(row?.conid ?? "");
    if (validContract(explicitConid) && (row?.H == null || row.H === "")) {
      // GET rows may include textual C metadata alongside the actual conid.
      // POST uses C for the contract ID; do not confuse the two shapes.
      if (ids.some((value) => validContract(value) && value !== explicitConid))
        throw unsupportedRow(row);
      return { C: explicitConid };
    }
    if (
      typeof row?.H === "string" &&
      ids.every((id) => ["-1", "0"].includes(id))
    )
      return { H: row.H };
    if (
      ids.length &&
      ids.every((id) => validContract(id) && id === ids[0]) &&
      (row?.H == null || row.H === "")
    )
      return { C: ids[0] };
    // Do not rebuild an unfamiliar row as an empty list or drop a header.
    throw unsupportedRow(row);
  });
}

export async function addWatchlistInstrument(
  client,
  body,
  assertAuthorized = async () => {},
) {
  const { watchlistId: id, conid } = body;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    id.length > 128 ||
    !validContract(conid)
  )
    throw unavailable("INVALID_WATCHLIST", 400);
  const lists = watchlistSummaries(await client.getAllWatchlists());
  const list = lists.find((row) => listId(row) === id);
  if (!list) throw unavailable("RESOURCE_DENIED", 403);
  if (!list.editable) throw unavailable("WATCHLIST_READ_ONLY", 403);
  const detail = await client.getWatchlistInformation(id);
  if (readOnly(detail)) throw unavailable("WATCHLIST_READ_ONLY", 403);
  const rows = detailRows(detail, id);
  if (rows.some((row) => row.C === conid))
    return { watchlist: detail, alreadyPresent: true };
  const expected = [{ C: conid }, ...rows];
  await assertAuthorized();
  try {
    // Never delete/recreate a customer list or replay this mutation.
    await client.saveWatchlist({ id, name: detail.name, rows: expected });
  } catch (error) {
    if ([401, 403, 429].includes(error?.statusCode)) throw error;
    // A failed response may follow a successful write. Reconcile with a GET.
  }
  try {
    const updated = await client.getWatchlistInformation(id);
    if (
      updated.name === detail.name &&
      JSON.stringify(detailRows(updated, id)) === JSON.stringify(expected)
    )
      return { watchlist: updated, alreadyPresent: false };
  } catch (error) {
    if ([401, 403, 429].includes(error?.statusCode)) throw error;
  }
  throw unavailable("WATCHLIST_UPDATE_UNCONFIRMED", 502);
}
