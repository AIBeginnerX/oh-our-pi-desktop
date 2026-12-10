// @effect-diagnostics nodeBuiltinImport:off -- The key tool is a CLI over real files, so these tests run it as one.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

const scriptPath = NodePath.join(import.meta.dirname, "feed-signing-key.mjs");
const roots: Array<string> = [];

const tempRoot = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "oop-feed-key-cli-"));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

const run = (...args: ReadonlyArray<string>) =>
  NodeChildProcess.spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });

describe("feed-signing-key", () => {
  it("generates a 0600 PKCS#8 key in a new 0700 folder and prints the public key", () => {
    const out = NodePath.join(tempRoot(), "state", "feed.pem");
    const generated = run("generate", "--out", out);
    expect(generated.status).toBe(0);

    expect(NodeFS.statSync(out).mode & 0o777).toBe(0o600);
    expect(NodeFS.statSync(NodePath.dirname(out)).mode & 0o777).toBe(0o700);
    const pem = NodeFS.readFileSync(out, "utf8");
    expect(pem).toContain("BEGIN PRIVATE KEY");
    expect(NodeCrypto.createPrivateKey(pem).asymmetricKeyType).toBe("ed25519");

    const printed = /([a-f0-9]{64})\s*$/u.exec(generated.stdout)?.[1];
    expect(printed).toBeDefined();
    const shown = run("public", "--key", out);
    expect(shown.status).toBe(0);
    expect(shown.stdout.trim()).toBe(printed);
  });

  it("refuses to overwrite an existing key", () => {
    const out = NodePath.join(tempRoot(), "feed.pem");
    expect(run("generate", "--out", out).status).toBe(0);
    const before = NodeFS.readFileSync(out, "utf8");
    const again = run("generate", "--out", out);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("already exists");
    expect(NodeFS.readFileSync(out, "utf8")).toBe(before);
  });

  it("refuses a private key that is a symbolic link", () => {
    const root = tempRoot();
    const real = NodePath.join(root, "real.pem");
    const link = NodePath.join(root, "link.pem");
    expect(run("generate", "--out", real).status).toBe(0);
    NodeFS.symlinkSync(real, link);
    const opened = run("public", "--key", link);
    expect(opened.status).toBe(1);
    expect(opened.stderr).toContain("not a regular file");
    expect(opened.stderr).toContain(link);
  });

  it("prints the public key only for a key nobody else can read", () => {
    const out = NodePath.join(tempRoot(), "feed.pem");
    run("generate", "--out", out);
    NodeFS.chmodSync(out, 0o644);
    const opened = run("public", "--key", out);
    expect(opened.status).toBe(1);
    expect(opened.stderr).toContain("accessible to other users");
    expect(opened.stdout).toBe("");
    expect(run("public", "--key", NodePath.join(NodePath.dirname(out), "missing.pem")).status).toBe(
      1,
    );
  });

  it("rejects unknown commands and options", () => {
    expect(run().status).toBe(1);
    expect(run("rotate").status).toBe(1);
    expect(run("generate", "--force").status).toBe(1);
    expect(run("public", "--out", "x").status).toBe(1);
  });
});
