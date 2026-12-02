import {
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { Buffer } from "node:buffer";
import { promisify } from "node:util";
import { auditDate, tokenHash } from "./databaseState.mjs";
import { httpError } from "./security.mjs";
import { loginCodeMinutes } from "./loginChallenges.mjs";

const derive = promisify(scrypt);
const minute = 60_000;

export function createDatabaseLoginChallenges({
  state,
  findAccount,
  sendLoginCode,
  onDeliveryError = () => {},
  now = Date.now,
}) {
  let deliveries = 0;
  async function request(username) {
    if (!sendLoginCode || deliveries >= 25)
      throw httpError(503, "Email delivery unavailable", {
        code: "EMAIL_UNAVAILABLE",
      });
    deliveries++;
    let scheduled = false,
      hash;
    try {
      const timestamp = now(),
        stamp = auditDate(timestamp);
      const token = randomBytes(32).toString("base64url");
      hash = tokenHash(token);
      const code = String(randomInt(1_000_000)).padStart(6, "0");
      const salt = randomBytes(16).toString("hex");
      // A salted, deliberately expensive digest avoids storing the six-digit code.
      const digest = (await derive(code, salt, 32)).toString("hex");
      const usernameHash = createHash("sha256").update(username).digest("hex");
      await state.transaction(async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,2))",
          [usernameHash],
        );
        const row = (
          await client.query(
            "SELECT * FROM public.login_recipient WHERE username_hash=$1 FOR UPDATE",
            [usernameHash],
          )
        ).rows[0];
        const fresh = !row || Number(row.window_until) <= timestamp;
        const blockedUntil = fresh
          ? 0
          : row.request_count >= 5
            ? Number(row.window_until)
            : Number(row.next_request_at);
        if (blockedUntil > timestamp)
          throw httpError(429, "Too many code requests", {
            retryAfter: Math.ceil((blockedUntil - timestamp) / 1000),
          });
        if (!row) {
          const count = (
            await client.query(
              "SELECT count(*)::integer AS count FROM public.login_recipient WHERE window_until>$1",
              [timestamp],
            )
          ).rows[0].count;
          if (count >= 10_000)
            throw httpError(429, "Too many code requests", { retryAfter: 60 });
        }
        const recipientId = row?.id ?? randomUUID(),
          challengeId = randomUUID();
        await client.query(
          "DELETE FROM public.login_challenge WHERE recipient_id=$1",
          [recipientId],
        );
        await client.query(
          `INSERT INTO public.login_recipient
          (id,created,updated,username_hash,request_count,window_until,next_request_at,challenge_id)
          VALUES($1,$2,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,
          request_count=excluded.request_count,window_until=excluded.window_until,
          next_request_at=excluded.next_request_at,challenge_id=excluded.challenge_id`,
          [
            recipientId,
            stamp,
            usernameHash,
            fresh ? 1 : row.request_count + 1,
            fresh ? timestamp + 60 * minute : row.window_until,
            timestamp + minute,
            challengeId,
          ],
        );
        await client.query(
          `INSERT INTO public.login_challenge
          (id,created,updated,token_hash,recipient_id,code_hash,code_salt,expires_at)
          VALUES($1,$2,$2,$3,$4,$5,$6,$7)`,
          [
            challengeId,
            stamp,
            hash,
            recipientId,
            digest,
            salt,
            timestamp + loginCodeMinutes * minute,
          ],
        );
      });
      let link;
      try {
        link = await findAccount(username);
      } catch (error) {
        await state.query(
          "DELETE FROM public.login_challenge WHERE token_hash=$1",
          [hash],
        );
        throw error;
      }
      if (link) {
        const active = await state.query(
          `UPDATE public.login_challenge SET subject=$1,ibkr_username=$2,updated=$3
          WHERE token_hash=$4 AND expires_at>$5 RETURNING id`,
          [link.subject, link.ibkrUsername, auditDate(now()), hash, now()],
        );
        if (active.rowCount) {
          scheduled = true;
          setImmediate(async () => {
            try {
              await sendLoginCode(link.email, code);
            } catch {
              await state
                .query(
                  "DELETE FROM public.login_challenge WHERE token_hash=$1",
                  [hash],
                )
                .catch(() => {});
              onDeliveryError();
            } finally {
              deliveries--;
            }
          });
        }
      } else
        await state.query(
          "DELETE FROM public.login_challenge WHERE token_hash=$1",
          [hash],
        );
      return token;
    } finally {
      if (!scheduled) deliveries--;
    }
  }
  async function consume(id, code) {
    const hash = tokenHash(id);
    if (!hash || typeof code !== "string" || !/^\d{6}$/.test(code)) return null;
    return state.transaction(async (client) => {
      const row = (
        await client.query(
          "SELECT * FROM public.login_challenge WHERE token_hash=$1 FOR UPDATE",
          [hash],
        )
      ).rows[0];
      if (!row) return null;
      if (Number(row.expires_at) <= now() || row.attempts >= 5) {
        await client.query("DELETE FROM public.login_challenge WHERE id=$1", [
          row.id,
        ]);
        return null;
      }
      const provided = await derive(code, row.code_salt, 32);
      const matches = timingSafeEqual(
        provided,
        Buffer.from(row.code_hash, "hex"),
      );
      if (matches || row.attempts + 1 >= 5)
        await client.query("DELETE FROM public.login_challenge WHERE id=$1", [
          row.id,
        ]);
      else
        await client.query(
          "UPDATE public.login_challenge SET attempts=attempts+1,updated=$1 WHERE id=$2",
          [auditDate(now()), row.id],
        );
      return matches && row.subject
        ? { subject: row.subject, ibkrUsername: row.ibkr_username }
        : null;
    });
  }
  return { request, consume };
}
