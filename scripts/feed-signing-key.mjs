#!/usr/bin/env node

// The Ed25519 key that signs the local update feed (oop-update.json.sig). The private key stays outside
// the repository and outside the Drive folder; a build embeds only the public key (OOP_FEED_SIGNING_PUBLIC_KEYS).
//   node scripts/feed-signing-key.mjs generate [--out <path>]   create a key; refuses to overwrite one
//   node scripts/feed-signing-key.mjs public [--key <path>]     print the public key as 64 hex characters
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  encodeFeedSignatureFile,
  feedSignatureMessage,
} from "../apps/desktop/src/updates/LocalPkgFeedSignature.ts";

export const DEFAULT_FEED_KEY_PATH = NodePath.join(
  NodeOS.homedir(),
  ".local",
  "state",
  "oop-release",
  "feed-signing-ed25519.pem",
);
const USAGE =
  "Usage: node scripts/feed-signing-key.mjs generate [--out <path>] | public [--key <path>]";

/** The raw 32-byte Ed25519 public key as lowercase hex. */
export function publicKeyHex(privateKey) {
  const der = NodeCrypto.createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return der.subarray(der.length - 32).toString("hex");
}

/** Creates a key pair and writes the private key as a PKCS#8 PEM (0600). An existing file is never touched. */
export async function generateFeedSigningKey(outPath = DEFAULT_FEED_KEY_PATH) {
  const target = NodePath.resolve(outPath);
  await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true, mode: 0o700 });
  const { privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  try {
    await NodeFSP.writeFile(target, pem, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") {
      throw new Error(`${target} already exists; it was not overwritten.`, { cause: error });
    }
    throw error;
  }
  await NodeFSP.chmod(target, 0o600);
  return { path: target, publicKey: publicKeyHex(privateKey) };
}

/** Reads a private key file: a regular file nobody but its owner can access, holding an Ed25519 key. */
export async function readFeedSigningKey(keyPath) {
  const target = NodePath.resolve(keyPath);
  // lstat: a symbolic link is refused, whatever it points to.
  const stat = await NodeFSP.lstat(target);
  if (!stat.isFile()) throw new Error(`${target} is not a regular file.`);
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new Error(`${target} is not owned by the current user.`);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(
      `${target} is accessible to other users (mode ${(stat.mode & 0o777).toString(8)}); run chmod 600 on it.`,
    );
  }
  let privateKey;
  try {
    privateKey = NodeCrypto.createPrivateKey(await NodeFSP.readFile(target, "utf8"));
  } catch (error) {
    throw new Error(`${target} does not hold a readable private key.`, { cause: error });
  }
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error(`${target} is not an Ed25519 private key.`);
  }
  return privateKey;
}

/** The signature file's text for the exact manifest bytes. */
export function signFeedManifest(privateKey, manifestBytes) {
  return encodeFeedSignatureFile(
    NodeCrypto.sign(null, feedSignatureMessage(manifestBytes), privateKey),
  );
}

function parseOption(argv, name) {
  if (argv.length === 0) return undefined;
  if (argv.length !== 2 || argv[0] !== name || !argv[1] || argv[1].startsWith("--")) {
    throw new Error(USAGE);
  }
  return argv[1];
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const [command, ...rest] = argv;
  if (command === "generate") {
    const out = parseOption(rest, "--out");
    const { path, publicKey } = await generateFeedSigningKey(out);
    log(`Private key: ${path}\nPublic key (embed with OOP_FEED_SIGNING_PUBLIC_KEYS): ${publicKey}`);
    return;
  }
  if (command === "public") {
    log(
      publicKeyHex(await readFeedSigningKey(parseOption(rest, "--key") ?? DEFAULT_FEED_KEY_PATH)),
    );
    return;
  }
  throw new Error(USAGE);
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch (error) {
    console.error(`[feed-signing-key] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
