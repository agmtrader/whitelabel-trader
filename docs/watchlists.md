# Adding assets to IBKR watchlists

The asset detail screen provides **Agregar a mi lista** and a picker of editable
personal IBKR lists. It defaults to the currently selected list when editable.
The picker checks membership and disables adding a duplicate. Confirmed additions
update the shared selected-list state used by Inicio and Mercado; saving to
another list does not change the current selection. New additions are saved at
the beginning of their destination list, retaining the relative order of all
existing entries, so they remain visible in Inicio and Mercado after reloading.
Both views provide **Ver más** to reach entries beyond the first 25; expanding
the list keeps refreshing quotes for all visible entries, including earlier
pages. The backend retains the visible subscriptions while requesting quotes in
sequential batches of at most 100 contract IDs (up to 1,000 per refresh, subject
to the account's IBKR market data entitlements). Switching
lists resets the visible count to 25 and replaces the set of polled assets.
IBKR remains the source of
truth and no separate app-owned watchlist storage is introduced.

Favorites and Watchlist use this same save path by their IBKR list IDs. The
identifier normalization, header preservation, duplicate checks and newest-first
ordering apply to every editable personal list; adding to Watchlist does not
modify Favorites.

## Availability and ownership

Watchlist editing is always enabled for owned, editable personal IBKR lists.
There is no environment flag or release gate. `editable` describes the provider
list's permissions. System lists, read-only lists and lists whose ownership
category is unknown remain readable but cannot be edited.

The current official [POST watchlist reference](https://www.interactivebrokers.com/docs/web-api/api-reference/trading/trading-watchlists/post-new-watchlist.md)
and [live OpenAPI specification](https://api.ibkr.com/gw/api/v3/api-docs/iblink)
document creation with a unique ID, not existing-ID update behavior. The adapter
uses the same endpoint with the owned list's existing ID. On December 8, 2026,
the owner confirmed that assets added through the app appeared in TWS. This is
observed provider behavior, not claimed as documented update support.

## Application route

`POST /accounts/ibkr/watchlist/instruments` accepts exactly:

```json
{ "watchlistId": "12345", "conid": "265598" }
```

It requires an active app session and brokerage connection, rejects query-string
overrides, and runs inside the existing per-user brokerage serialization/lock.
The backend obtains the user's lists through that user's IBKR session, checks
membership in `user_lists` and read-only flags, and reads the complete target
list. A duplicate returns the current list without making a provider write.

The IBKR adapter sends `POST /iserver/watchlist` with `{id, name, rows}` using the
server-held SSO token. For read responses containing a valid explicit `conid`,
that identifier is serialized as the write row's `C`; a nonnumeric read-side
`C` value is not treated as another contract ID. Two conflicting positive
numeric identifiers still reject the operation. It preserves contract rows and documented blank rows in
order. Explicit string `H` headers are retained verbatim, including named headers
and rows with absent or `-1`/`0` placeholder contract IDs. This preserves an
existing representation; named-header support is not specified by the current
official write schema and still requires provider write/read confirmation.
The app does not infer a header from `name` alone or discard a conflicting
positive contract ID. Unrecognized rows reject the operation before writing
instead of dropping entries. These failures log field types and identifier kinds
only, without header text, asset names or contract/account identifiers.
The adapter bypasses automatic session-priming retries and
never deletes or recreates a list.

The creation response may contain an empty `instruments` array, so it is not used
as evidence of success. A fresh GET must confirm the existing ID, name, all prior
rows and the added contract before the route returns
`{watchlist, alreadyPresent: false}`. A duplicate returns `alreadyPresent: true`.
A transport failure is reconciled through that same GET without replaying the
POST. Unconfirmed results return `WATCHLIST_UPDATE_UNCONFIRMED`; auth and pacing
errors retain the existing API behavior. Any subsequent attempt reads fresh
provider contents again before writing.

Serialization prevents concurrent additions through this app from overwriting
each other. It cannot prevent a simultaneous edit from another IBKR client; the
documented API provides no conditional-write/version contract for this flow.

## Live verification

Use a disposable personal watchlist in an explicitly authorized IBKR test
session. Record the starting ID, name and full contents, including blank rows if
present.

1. Add an asset through Mercado → asset detail → Agregar a mi lista.
2. Confirm the same list ID/name and all original rows survive, and the added
   contract appears in IBKR itself and in both app list views.
3. Repeat the addition and confirm there is one copy and no second provider POST.
4. Add to another editable list and confirm the current selection stays unchanged.
5. Check system/read-only list rejection and provider rejection/timeout handling.

If IBKR rejects updating an existing ID, resolve the provider contract with IBKR.
Do not switch to deleting and recreating customer lists. Local tests inject
transport responses that simulate existing-ID updates;
their passing does not establish live provider support.
