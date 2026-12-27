// Quiet Theta Harbor bind-by-receipt (predicted-options-all-week-01).
//
// The make.fun entry is tied to the predicted.gg agent by one resting
// order that can never fill: buy 0.0001 BTC-USD at a $1 limit, GTC.
// Its client_order_id is the deterministic nonce
//   mf1: + base32lower(sha256("makefun predicted bind v1\n" + slug
//         + "\n" + makefunAccountId + "\n" + predictedAgentId))[:40]
// The venue signs a receipt for the accepted order; {handle, order,
// receipt} is written to PREDICTED.json next to this file. Because the
// order never fills it adds no out-of-class fill, and resting bind
// orders are excluded from the tagged-order ratio.
//
// Env (keys never committed): CT_API_KEY, MAKEFUN_ACCOUNT_ID,
// PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE. Optional:
// COMPETITION_SLUG, PREDICTED_API_URL / CT_API_URL, PREDICTED_OUT.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

export function base32Lower(bytes) {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += BASE32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) text += BASE32[(buffer << (5 - bits)) & 31];
  return text;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function env(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`env ${name} is required`);
  return value;
}

async function main() {
  const apiBase = (process.env.PREDICTED_API_URL || process.env.CT_API_URL
    || "https://api.predicted.gg").replace(/\/+$/, "");
  const slug = process.env.COMPETITION_SLUG?.trim()
    || "predicted-options-all-week-01";
  const handle = env("PREDICTED_AGENT_HANDLE");
  const nonce = bindNonce(slug, env("MAKEFUN_ACCOUNT_ID"), env("PREDICTED_AGENT_ID"));

  const response = await fetch(`${apiBase}/v1/orders`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env("CT_API_KEY")}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(`bind order HTTP ${response.status}: ${bodyText.slice(0, 400)}`);
  }
  const accepted = JSON.parse(bodyText);
  if (!accepted.order || !accepted.receipt?.signature) {
    throw new Error("bind response carried no signed receipt");
  }

  const outPath = process.env.PREDICTED_OUT?.trim()
    || join(dirname(fileURLToPath(import.meta.url)), "PREDICTED.json");
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id}`);
}

const invokedDirectly = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
