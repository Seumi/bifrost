import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { loadSigningKey, readPublicKey, signModuleFile, verifyModuleFile, xsgnDocument } from "../../tooling/pixinsight-signing/code.mjs";
import { publicKeyFromScalar } from "../../tooling/pixinsight-signing/ed25519.mjs";

export function syntheticSigningKey() {
  const expanded = crypto.createHash("sha512").update(Buffer.alloc(32, 7)).digest();
  expanded[0] &= 248; expanded[31] &= 127; expanded[31] |= 64;
  return { developerId: "BifrostTest", expandedKey: expanded, publicKey: publicKeyFromScalar(expanded.subarray(0, 32)) };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bifrost-sign-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const module = path.join(root, "Bifrost-pxm.so");
  fs.writeFileSync(module, "synthetic module bytes");
  const key = syntheticSigningKey();
  const signature = signModuleFile(module, key, { timestamp: "2026-09-30T00:00:00.000Z" });
  return { root, module, key, signature };
}

test("module signature verifies with public data and detects binary tampering", (t) => {
  const f = fixture(t);
  assert.equal(verifyModuleFile(f.module, f.signature, { developerId: f.key.developerId, publicKey: f.key.publicKey }), true);
  fs.appendFileSync(f.module, "changed");
  assert.equal(verifyModuleFile(f.module, f.signature, f.key), false);
});

test("verification rejects a different signing identity and malformed/ambiguous XML", (t) => {
  const f = fixture(t);
  assert.equal(verifyModuleFile(f.module, f.signature, { publicKey: f.key.publicKey, developerId: "another" }), false);
  const xml = fs.readFileSync(f.signature, "utf8");
  fs.writeFileSync(f.signature, xml.replace("</Signature>", "<Timestamp>duplicate</Timestamp></Signature>"));
  assert.throws(() => verifyModuleFile(f.module, f.signature, f.key), /timestamp/);
});

test("private key loading is explicit and validates key pairs without printing data", (t) => {
  const f = fixture(t);
  const keyFile = path.join(f.root, "key.json");
  fs.writeFileSync(keyFile, JSON.stringify({ developerId: f.key.developerId, expandedKeyHex: f.key.expandedKey.toString("hex"), publicKeyHex: f.key.publicKey.toString("hex") }), { mode: 0o600 });
  assert.deepEqual(loadSigningKey({ env: {}, keyFile }).publicKey, f.key.publicKey);
  assert.throws(() => loadSigningKey({ env: {} }), /Configure/);
  assert.throws(() => loadSigningKey({ env: { PI_SIGN_KEY: "invalid", PI_SIGN_DEVELOPER_ID: "test" } }), /encoding/);
});

test("public identity parsing needs no private key", (t) => {
  const f = fixture(t);
  const file = path.join(f.root, "public.json");
  fs.writeFileSync(file, JSON.stringify({ developerId: f.key.developerId, publicKeyHex: f.key.publicKey.toString("hex") }));
  assert.deepEqual(readPublicKey(file), { developerId: f.key.developerId, publicKey: f.key.publicKey });
});

test("XML identity data is escaped instead of becoming markup", () => {
  const xml = xsgnDocument({ developerId: 'dev"&<', timestamp: "time", creationTime: "time", signature: Buffer.alloc(64) });
  assert.match(xml, /developerId="dev&quot;&amp;&lt;"/);
});
