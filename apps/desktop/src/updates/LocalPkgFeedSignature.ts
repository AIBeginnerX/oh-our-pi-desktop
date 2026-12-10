import * as NodeCrypto from "node:crypto";

/**
 * The publisher signature of a local update feed. This module is pure (no file
 * I/O, only `node:crypto`) because the runtime check, the publishing scripts and
 * the release verifier all share it: one definition of the file name, the
 * signed bytes and the accepted file format.
 *
 * The signature file `oop-update.json.sig` sits next to the manifest and holds
 * exactly `{"schemaVersion":1,"algorithm":"ed25519","signature":"<base64>"}`.
 * The signed message is `FEED_SIGNATURE_DOMAIN` followed by the manifest file's
 * bytes exactly as read, never a re-serialization of the parsed manifest.
 */

export const FEED_SIGNATURE_FILE_NAME = "oop-update.json.sig";
export const MAX_FEED_SIGNATURE_BYTES = 1024;
/** Keeps a signature made for the feed from being valid for any other Ed25519 use of the same key. */
export const FEED_SIGNATURE_DOMAIN = "oop-update-feed-v1\n";
/** An Ed25519 public key as the 32 raw bytes in lowercase hex. */
export const FEED_PUBLIC_KEY_PATTERN = /^[a-f0-9]{64}$/;

const ED25519_SIGNATURE_BYTES = 64;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** The bytes that are signed for a manifest file's exact bytes. */
export const feedSignatureMessage = (manifestBytes: Uint8Array): Buffer =>
  Buffer.concat([Buffer.from(FEED_SIGNATURE_DOMAIN, "utf8"), manifestBytes]);

/** The signature file's text for a raw 64-byte Ed25519 signature. */
export const encodeFeedSignatureFile = (signature: Uint8Array): string =>
  `${JSON.stringify({
    schemaVersion: 1,
    algorithm: "ed25519",
    signature: Buffer.from(signature).toString("base64"),
  })}\n`;

/** The raw signature from a signature file's bytes, or `undefined` for anything that is not the exact format. */
export const parseFeedSignatureFile = (bytes: Uint8Array): Buffer | undefined => {
  if (bytes.length === 0 || bytes.length > MAX_FEED_SIGNATURE_BYTES) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();
  if (keys.join(",") !== "algorithm,schemaVersion,signature") return undefined;
  const { schemaVersion, algorithm, signature } = record;
  if (schemaVersion !== 1 || algorithm !== "ed25519" || typeof signature !== "string") {
    return undefined;
  }
  const decoded = Buffer.from(signature, "base64");
  // Lenient base64 decoders skip stray characters; only the canonical spelling is accepted.
  return decoded.length === ED25519_SIGNATURE_BYTES && decoded.toString("base64") === signature
    ? decoded
    : undefined;
};

const publicKeyFromHex = (key: string): NodeCrypto.KeyObject | undefined => {
  if (!FEED_PUBLIC_KEY_PATTERN.test(key)) return undefined;
  try {
    return NodeCrypto.createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(key, "hex")]),
      format: "der",
      type: "spki",
    });
  } catch {
    return undefined;
  }
};

/**
 * True when the signature file is well formed and any one of `feedKeys` signed
 * the domain-prefixed manifest bytes. Every other outcome is false.
 */
export const verifyFeedSignature = (input: {
  readonly manifestBytes: Uint8Array;
  readonly signatureFileBytes: Uint8Array;
  readonly feedKeys: ReadonlyArray<string>;
}): boolean => {
  const signature = parseFeedSignatureFile(input.signatureFileBytes);
  if (signature === undefined) return false;
  const message = feedSignatureMessage(input.manifestBytes);
  return input.feedKeys.some((key) => {
    const publicKey = publicKeyFromHex(key);
    if (publicKey === undefined) return false;
    try {
      return NodeCrypto.verify(null, message, publicKey, signature);
    } catch {
      return false;
    }
  });
};
