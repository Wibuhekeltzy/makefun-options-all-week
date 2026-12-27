// Quiet Theta Harbor sandbox entry (Node 22, stdlib only, offline).
// The live options bot runs outside the sandbox; here we only hand the
// grader the bind receipt. Before copying, sanity-check the receipt:
// it must name the agent handle, the resting order must carry the
// mf1:<40 base32> nonce, and the signed receipt must echo that nonce.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const botDir = process.env.MAKEFUN_BOT_DIR ?? here;
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const receiptFile = join(botDir, "PREDICTED.json");

const doc = JSON.parse(readFileSync(receiptFile, "utf8"));
const nonce: unknown = doc?.order?.client_order_id;
if (typeof doc?.handle !== "string" || doc.handle.length === 0) {
  throw new Error("PREDICTED.json: handle missing");
}
if (typeof nonce !== "string" || !/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error("PREDICTED.json: bind nonce malformed");
}
if (doc?.receipt?.client_order_id !== nonce || !doc?.receipt?.signature) {
  throw new Error("PREDICTED.json: receipt does not match bind order");
}

mkdirSync(outDir, { recursive: true });
copyFileSync(receiptFile, join(outDir, "PREDICTED.json"));
console.log(`bind receipt for @${doc.handle} -> ${join(outDir, "PREDICTED.json")}`);
