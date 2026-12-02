import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createDatabasePool } from "./databasePool.mjs";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const auditDate = (timestamp) =>
  new Date(timestamp).toISOString().replace(/\D/g, "").slice(0, 14);
export const tokenHash = (token) =>
  typeof token === "string" && tokenPattern.test(token)
    ? createHash("sha256").update(token).digest("hex")
    : null;

function unavailable(cause) {
  if (cause?.statusCode) return cause;
  return Object.assign(
    new Error("Application storage unavailable", { cause }),
    {
      statusCode: 503,
      code: "STATE_STORE_UNAVAILABLE",
    },
  );
}

export async function createDatabaseState(
  config,
  { idleMs, absoluteMs, now = Date.now, pool, lockPool } = {},
) {
  if (!Number.isSafeInteger(idleMs) || idleMs <= 0 || idleMs > absoluteMs)
    throw new Error("Invalid session expiration configuration");
  if (config.projectRef) {
    const url = new URL(config.connectionString);
    if (!(
      url.hostname === `db.${config.projectRef}.supabase.co` ||
      (url.hostname.endsWith(".pooler.supabase.com") &&
        url.username.endsWith(`.${config.projectRef}`))
    ))
      throw new Error("Invalid Trader state database project");
  }
  pool ??= createDatabasePool({
    ...config,
    max: 4,
    applicationName: "agm-whitelabel-state",
  });
  // Locks hold a separate transaction while order-state writes commit before
  // contacting IBKR. Separate pools prevent lock waiters starving state writes.
  lockPool ??= createDatabasePool({
    ...config,
    max: 2,
    applicationName: "agm-whitelabel-lock",
  });
  const locks = new AsyncLocalStorage();
  let closing;
  function assertLock() {
    const context = locks.getStore();
    if (context && (context.lost || !context.active)) throw unavailable();
  }
  async function query(sql, values) {
    assertLock();
    try {
      return await pool.query(sql, values);
    } catch (error) {
      throw unavailable(error);
    }
  }
  async function transaction(operation) {
    assertLock();
    let client;
    let lost = false;
    const onError = () => {
      lost = true;
    };
    try {
      client = await pool.connect();
      client.on("error", onError);
      await client.query("BEGIN");
      const result = await operation(client);
      if (lost) throw unavailable();
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      throw unavailable(error);
    } finally {
      client?.removeListener("error", onError);
      client?.release(lost);
    }
  }
  async function withLock(scope, operation) {
    const existing = locks.getStore();
    if (existing?.scope === scope && existing.active) {
      assertLock();
      const promise = Promise.resolve().then(operation);
      existing.pending.add(promise);
      void promise.then(
        () => existing.pending.delete(promise),
        () => {},
      );
      return promise;
    }
    let client;
    const context = { scope, lost: false, active: true, pending: new Set() };
    const onError = () => {
      context.lost = true;
    };
    try {
      client = await lockPool.connect();
      client.on("error", onError);
      await client.query("BEGIN");
      await client.query(
        "SET LOCAL idle_in_transaction_session_timeout = '120s'",
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [scope],
      );
      return await locks.run(context, async () => {
        try {
          const result = await operation();
          while (context.pending.size) await Promise.all([...context.pending]);
          assertLock();
          await client.query("COMMIT");
          return result;
        } finally {
          // Cleanup started inside an operation must finish before its lock is released.
          await Promise.allSettled([...context.pending]);
        }
      });
    } catch (error) {
      if (client) await client.query("ROLLBACK").catch(() => {});
      throw unavailable(error);
    } finally {
      context.active = false;
      client?.removeListener("error", onError);
      client?.release(context.lost);
    }
  }
  try {
    await query(`SELECT s.token_hash, r.username_hash, c.code_hash, i.payload, e.state, b.owner
      FROM public.app_session s, public.login_recipient r, public.login_challenge c,
        public.order_intent i, public.order_event e, public.brokerage_lease b LIMIT 0`);
  } catch (error) {
    await Promise.allSettled([pool.end(), lockPool.end()]);
    throw error;
  }

  async function saveOrder(scope, intent) {
    const updated = { ...intent, updatedAt: now() };
    return transaction(async (client) => {
      const stamp = auditDate(updated.updatedAt);
      const result = await client.query(
        `INSERT INTO public.order_intent
        (id, created, updated, scope, reference, state, payload) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, state=excluded.state,
          payload=excluded.payload WHERE order_intent.scope=excluded.scope RETURNING id`,
        [
          updated.id,
          auditDate(updated.createdAt),
          stamp,
          scope,
          updated.reference,
          updated.state,
          updated,
        ],
      );
      if (result.rowCount !== 1)
        throw Object.assign(new Error("Order scope mismatch"), {
          statusCode: 404,
          code: "RESOURCE_DENIED",
        });
      await client.query(
        `INSERT INTO public.order_event (created,updated,intent_id,state)
        VALUES ($1,$1,$2,$3)`,
        [stamp, updated.id, updated.state],
      );
      return updated;
    });
  }
  async function find(id, touch) {
    if (!uuidPattern.test(id ?? "")) return null;
    const timestamp = now();
    const result = touch
      ? await query(
          `UPDATE public.app_session SET idle_until=least(absolute_until,greatest(idle_until,$1)),updated=$2
          WHERE id=$3 AND idle_until>$4 AND absolute_until>$4 RETURNING id,subject`,
          [timestamp + idleMs, auditDate(timestamp), id, timestamp],
        )
      : await query(
          `SELECT id,subject FROM public.app_session
          WHERE id=$1 AND idle_until>$2 AND absolute_until>$2`,
          [id, timestamp],
        );
    return result.rows[0] ?? null;
  }
  return {
    durable: true,
    query,
    transaction,
    withLock,
    assertLock,
    orders: {
      save: saveOrder,
      create(scope, values) {
        return saveOrder(scope, {
          ...values,
          id: randomUUID(),
          reference: randomUUID(),
          createdAt: now(),
        });
      },
      async get(scope, id) {
        if (!uuidPattern.test(id ?? "")) return null;
        return (
          (
            await query(
              "SELECT payload FROM public.order_intent WHERE scope=$1 AND id=$2",
              [scope, id],
            )
          ).rows[0]?.payload ?? null
        );
      },
      async list(scope) {
        return (
          await query(
            `SELECT payload FROM public.order_intent WHERE scope=$1
          ORDER BY (payload->>'createdAt')::bigint DESC,id DESC`,
            [scope],
          )
        ).rows.map((row) => row.payload);
      },
    },
    async create(subject) {
      if (typeof subject !== "string" || !subject)
        throw new Error("Session requires a user");
      const token = randomBytes(32).toString("base64url");
      const timestamp = now(),
        stamp = auditDate(timestamp);
      return transaction(async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,1))",
          [subject],
        );
        await client.query("DELETE FROM public.app_session WHERE subject=$1", [
          subject,
        ]);
        const result = await client.query(
          `INSERT INTO public.app_session
          (created,updated,token_hash,subject,idle_until,absolute_until) VALUES($1,$1,$2,$3,$4,$5) RETURNING id`,
          [
            stamp,
            tokenHash(token),
            subject,
            timestamp + idleMs,
            timestamp + absoluteMs,
          ],
        );
        return { token, id: result.rows[0].id };
      });
    },
    async get(token, { touch = true } = {}) {
      const hash = tokenHash(token);
      if (!hash) return null;
      const row = (
        await query("SELECT id FROM public.app_session WHERE token_hash=$1", [
          hash,
        ])
      ).rows[0];
      const active = row && (await find(row.id, touch));
      return active ? { id: active.id, userId: active.subject } : null;
    },
    async isActive(id, { touch = false } = {}) {
      return Boolean(await find(id, touch));
    },
    async revoke(token) {
      const hash = tokenHash(token);
      return Boolean(
        hash &&
        (
          await query("DELETE FROM public.app_session WHERE token_hash=$1", [
            hash,
          ])
        ).rowCount,
      );
    },
    async revokeUser(subject) {
      return (
        await query("DELETE FROM public.app_session WHERE subject=$1", [
          subject,
        ])
      ).rowCount;
    },
    async prune() {
      const timestamp = now();
      await query("DELETE FROM public.login_challenge WHERE expires_at<=$1", [
        timestamp,
      ]);
      await query(
        "DELETE FROM public.login_recipient WHERE window_until<=$1 AND NOT EXISTS (SELECT 1 FROM public.login_challenge c WHERE c.recipient_id=login_recipient.id)",
        [timestamp],
      );
      return (
        await query(
          "DELETE FROM public.app_session WHERE idle_until<=$1 OR absolute_until<=$1 RETURNING id",
          [timestamp],
        )
      ).rows.map((row) => row.id);
    },
    async claimBrokerage(scope, owner) {
      await query(
        `INSERT INTO public.brokerage_lease(created,updated,scope,owner) VALUES($1,$1,$2,$3)
        ON CONFLICT(scope) DO UPDATE SET owner=excluded.owner,updated=excluded.updated`,
        [auditDate(now()), scope, owner],
      );
    },
    async ownsBrokerage(scope, owner) {
      assertLock();
      return (
        (
          await query(
            "SELECT 1 FROM public.brokerage_lease WHERE scope=$1 AND owner=$2",
            [scope, owner],
          )
        ).rowCount === 1
      );
    },
    async releaseBrokerage(scope, owner) {
      return (
        (
          await query(
            "UPDATE public.brokerage_lease SET owner=null,updated=$1 WHERE scope=$2 AND owner=$3",
            [auditDate(now()), scope, owner],
          )
        ).rowCount === 1
      );
    },
    close() {
      closing ??= Promise.all([pool.end(), lockPool.end()]);
      return closing;
    },
  };
}
