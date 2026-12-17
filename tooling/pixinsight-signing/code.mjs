import fs from "node:fs";
import crypto from "node:crypto";
import { signWithExpandedKey, publicKeyFromScalar } from "./ed25519.mjs";

function hex(value, length, label) {
  if (typeof value !== "string" || !new RegExp(`^[0-9a-fA-F]{${length * 2}}$`).test(value.trim()))
    throw new Error(`Invalid ${label} encoding`);
  return Buffer.from(value.trim(), "hex");
}

/** Read the private key only inside the calling process; never log its contents or guess key paths. */
export function loadSigningKey({ env = process.env, keyFile } = {}) {
  let developerId = env.PI_SIGN_DEVELOPER_ID;
  let expandedKeyHex = env.PI_SIGN_KEY;
  let publicKeyHex = env.PI_SIGN_PUBLIC_KEY;
  if (!expandedKeyHex) {
    if (!keyFile) throw new Error("Configure PI_SIGN_KEY_FILE or PI_SIGN_KEY + PI_SIGN_DEVELOPER_ID");
    const stat = fs.lstatSync(keyFile);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Signing key must be a regular non-symlink file");
    if (process.platform !== "win32" && ((stat.mode & 0o077) || stat.uid !== process.getuid()))
      throw new Error("Signing key must belong to the current user and have mode 600");
    const stored = JSON.parse(fs.readFileSync(keyFile, "utf8"));
    developerId ||= stored.developerId;
    expandedKeyHex = stored.expandedKeyHex;
    publicKeyHex ||= stored.publicKeyHex;
  }
  if (typeof developerId !== "string" || !developerId.trim()) throw new Error("Signing developer id is required");
  const expandedKey = hex(expandedKeyHex, 64, "expanded signing key");
  const publicKey = publicKeyFromScalar(expandedKey.subarray(0, 32));
  if (publicKeyHex && !publicKey.equals(hex(publicKeyHex, 32, "public key")))
    throw new Error("Signing public/private key mismatch");
  return { developerId, expandedKey, publicKey };
}

export function modulePreimage({ data, developerId, timestamp, entitlements = [] }) {
  return crypto.createHash("sha512").update(data).update(developerId, "utf8")
    .update(timestamp, "utf8").update(entitlements.join("\n"), "utf8").digest();
}

export const signingTimestamp = (date = new Date()) => date.toISOString();
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&apos;");
const unescape = (text) => text.replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

export function xsgnDocument({ developerId, timestamp, creationTime, signature }) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<!--\nPixInsight XML Code Signature Format - XSGN version 1.0\nCreated with PixInsight software - https://pixinsight.com/\n-->\n` +
    `<xsgn version="1.0" xmlns="http://www.pixinsight.com/xsgn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.pixinsight.com/xsgn http://pixinsight.com/xsgn/xsgn-1.0.xsd">\n` +
    `   <CreationTime>${escape(creationTime)}</CreationTime>\n` +
    `   <Signature version="1.0" developerId="${escape(developerId)}">\n` +
    `      <Timestamp>${escape(timestamp)}</Timestamp>\n` +
    `      <CodeSignature encoding="Base64">${signature.toString("base64")}</CodeSignature>\n` +
    `   </Signature>\n</xsgn>\n`;
}

export function signModuleFile(modulePath, key, { timestamp = signingTimestamp() } = {}) {
  const signature = signWithExpandedKey(key.expandedKey,
    modulePreimage({ data: fs.readFileSync(modulePath), developerId: key.developerId, timestamp }), key.publicKey);
  const signaturePath = modulePath.replace(/\.[^.]+$/, ".xsgn");
  fs.writeFileSync(signaturePath, xsgnDocument({ developerId: key.developerId, timestamp, creationTime: timestamp, signature }));
  return signaturePath;
}

function single(xml, pattern, label) {
  const matches = [...xml.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`Invalid signature ${label}`);
  return unescape(matches[0][1]);
}

/** Verification consumes only the public key and never reads the private key; PixInsight identity trust still requires live verification. */
export function verifyModuleFile(modulePath, signaturePath, { publicKey, developerId } = {}) {
  if (!Buffer.isBuffer(publicKey) || publicKey.length !== 32) throw new Error("Verification requires a 32-byte public key");
  const xml = fs.readFileSync(signaturePath, "utf8");
  if (/<!DOCTYPE|<!ENTITY|<Entitlement/i.test(xml)) throw new Error("Unsupported signature XML construct");
  const encoded = single(xml, /<CodeSignature\b[^>]*>([^<]+)<\/CodeSignature>/g, "code");
  const timestamp = single(xml, /<Timestamp>([^<]+)<\/Timestamp>/g, "timestamp");
  const identity = single(xml, /\bdeveloperId="([^"]+)"/g, "identity");
  if (developerId && identity !== developerId) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  const signature = Buffer.from(encoded, "base64");
  if (signature.length !== 64) return false;
  return crypto.verify(null,
    modulePreimage({ data: fs.readFileSync(modulePath), developerId: identity, timestamp }),
    crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKey]), format: "der", type: "spki" }), signature);
}

export function readPublicKey(file) {
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof value.developerId !== "string" || !value.developerId) throw new Error("Invalid public signing identity");
  return { developerId: value.developerId, publicKey: hex(value.publicKeyHex, 32, "public key") };
}
