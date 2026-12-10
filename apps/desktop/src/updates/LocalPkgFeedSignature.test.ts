// @effect-diagnostics nodeBuiltinImport:off -- Signatures are made with node:crypto, the same primitive the verifier uses.
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "vite-plus/test";

import {
  FEED_SIGNATURE_DOMAIN,
  FEED_SIGNATURE_FILE_NAME,
  MAX_FEED_SIGNATURE_BYTES,
  encodeFeedSignatureFile,
  feedSignatureMessage,
  parseFeedSignatureFile,
  verifyFeedSignature,
} from "./LocalPkgFeedSignature.ts";

const makeKey = () => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  return { privateKey, hex: der.subarray(der.length - 32).toString("hex") };
};

const manifest = Buffer.from(
  '{"schemaVersion":1,"platform":"darwin","arch":"arm64","version":"0.0.50"}\n',
);
const signRaw = (privateKey: NodeCrypto.KeyObject, message: Uint8Array) =>
  NodeCrypto.sign(null, message, privateKey);
const signFeed = (privateKey: NodeCrypto.KeyObject, bytes: Uint8Array = manifest) =>
  Buffer.from(encodeFeedSignatureFile(signRaw(privateKey, feedSignatureMessage(bytes))));

describe("LocalPkgFeedSignature", () => {
  it("uses the documented file name and domain-prefixed message", () => {
    expect(FEED_SIGNATURE_FILE_NAME).toBe("oop-update.json.sig");
    expect(feedSignatureMessage(manifest).toString("utf8")).toBe(
      `oop-update-feed-v1\n${manifest.toString("utf8")}`,
    );
    expect(FEED_SIGNATURE_DOMAIN).toBe("oop-update-feed-v1\n");
  });

  it("accepts a signature by an embedded key, including the second of several", () => {
    const first = makeKey();
    const second = makeKey();
    const signatureFileBytes = signFeed(second.privateKey);
    expect(
      verifyFeedSignature({ manifestBytes: manifest, signatureFileBytes, feedKeys: [second.hex] }),
    ).toBe(true);
    expect(
      verifyFeedSignature({
        manifestBytes: manifest,
        signatureFileBytes,
        feedKeys: [first.hex, second.hex],
      }),
    ).toBe(true);
  });

  it("rejects a signature by a key that is not embedded", () => {
    const embedded = makeKey();
    const stranger = makeKey();
    expect(
      verifyFeedSignature({
        manifestBytes: manifest,
        signatureFileBytes: signFeed(stranger.privateKey),
        feedKeys: [embedded.hex],
      }),
    ).toBe(false);
  });

  it("rejects a manifest changed by one byte, even a whitespace-only change", () => {
    const key = makeKey();
    const signatureFileBytes = signFeed(key.privateKey);
    const flipped = Buffer.from(manifest);
    flipped[10] = flipped[10] === 0x41 ? 0x42 : 0x41;
    const reformatted = Buffer.concat([manifest, Buffer.from("\n")]);
    for (const manifestBytes of [flipped, reformatted]) {
      expect(verifyFeedSignature({ manifestBytes, signatureFileBytes, feedKeys: [key.hex] })).toBe(
        false,
      );
    }
  });

  it("rejects a signature made without the domain prefix", () => {
    const key = makeKey();
    const signatureFileBytes = Buffer.from(
      encodeFeedSignatureFile(signRaw(key.privateKey, manifest)),
    );
    expect(
      verifyFeedSignature({ manifestBytes: manifest, signatureFileBytes, feedKeys: [key.hex] }),
    ).toBe(false);
  });

  it("rejects malformed, oversized and extended signature files", () => {
    const key = makeKey();
    const good = JSON.parse(signFeed(key.privateKey).toString("utf8")) as Record<string, unknown>;
    const verify = (bytes: Uint8Array) =>
      verifyFeedSignature({
        manifestBytes: manifest,
        signatureFileBytes: bytes,
        feedKeys: [key.hex],
      });
    expect(verify(Buffer.from(JSON.stringify(good)))).toBe(true);

    const variants: ReadonlyArray<Uint8Array> = [
      Buffer.alloc(0),
      Buffer.from("not json"),
      Buffer.from("[]"),
      Buffer.from(JSON.stringify({ ...good, extra: 1 })),
      Buffer.from(JSON.stringify({ ...good, schemaVersion: 2 })),
      Buffer.from(JSON.stringify({ ...good, algorithm: "ed448" })),
      Buffer.from(JSON.stringify({ schemaVersion: 1, algorithm: "ed25519" })),
      Buffer.from(JSON.stringify({ ...good, signature: 5 })),
      Buffer.from(JSON.stringify({ ...good, signature: `${String(good.signature)}A` })),
      Buffer.from(JSON.stringify({ ...good, signature: String(good.signature).slice(4) })),
      Buffer.from(JSON.stringify({ ...good, signature: ` ${String(good.signature)}` })),
      Buffer.from(`${JSON.stringify(good)}${" ".repeat(MAX_FEED_SIGNATURE_BYTES)}`),
      Buffer.from([0xff, 0xfe, 0x7b, 0x7d]),
    ];
    for (const variant of variants) {
      expect(verify(variant)).toBe(false);
    }
    expect(
      parseFeedSignatureFile(Buffer.from(JSON.stringify({ ...good, extra: 1 }))),
    ).toBeUndefined();
  });

  it("rejects unusable keys without throwing", () => {
    const key = makeKey();
    const signatureFileBytes = signFeed(key.privateKey);
    for (const feedKeys of [[], ["zz"], [key.hex.toUpperCase()], ["0".repeat(64)]]) {
      expect(verifyFeedSignature({ manifestBytes: manifest, signatureFileBytes, feedKeys })).toBe(
        false,
      );
    }
  });
});
