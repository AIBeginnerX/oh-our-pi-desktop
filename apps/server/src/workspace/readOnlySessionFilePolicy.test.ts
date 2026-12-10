import { describe, expect, it } from "vite-plus/test";

import {
  isDeniedWorkspaceRelativePath,
  isDeniedWorkspaceRoot,
  isInsideServerStateDirectory,
} from "./readOnlySessionFilePolicy.ts";

const context = {
  homeDir: "/Users/alice",
  stateDirs: ["/Users/alice/.t3/userdata", "/Users/alice/.t3/caches"],
};

describe("isDeniedWorkspaceRelativePath", () => {
  it.each([
    ".git/config",
    "sub/.GIT/hooks/pre-commit",
    ".env",
    "apps/web/.env.local",
    ".ENV.production",
    "certs/server.pem",
    "certs/Server.KEY",
    "id_rsa",
    "keys/id_ed25519",
    "keys/id_ecdsa",
    "keys/id_dsa",
    "keys/id_ecdsa_sk",
    "keys/ID_ED25519_SK",
    "credentials.json",
    "cfg/.credentials.json",
    "Service-Account-prod.json",
    "service-account.json",
    "a/keystore.p12",
    "a/cert.PFX",
    "a/release.keystore",
    "a/release.jks",
    ".envrc",
    "secrets.json",
    "config/secrets.yaml",
    "infra/terraform.tfstate",
    "infra/terraform.tfstate.backup",
    ".htpasswd",
    "home/.pgpass",
    ".vault-token",
    ".codex/auth.json",
    "infra/.terraform/providers/x",
    ".config/gcloud/credentials.db",
    ".azure/accessTokens.json",
    ".npmrc",
    "pkg/.netrc",
    ".pypirc",
    ".git-credentials",
    ".ssh/config",
    "home/.aws/credentials",
    ".gnupg/pubring.kbx",
    ".config/gh/hosts.yml",
    ".docker/config.json",
    ".kube/config",
  ])("denies %s", (path) => {
    expect(isDeniedWorkspaceRelativePath(path)).toBe(true);
  });

  it.each([
    "src/index.ts",
    "README.md",
    ".gitignore",
    ".github/workflows/ci.yml",
    "environment.ts",
    "keys/id_rsa.pub",
    "keys/id_ed25519_sk.pub",
    "src/id_generator.ts",
    "id_custom_key",
    "auth.json",
    "src/secretsmanager.ts",
    "docs/service-accounts.md",
    "terraform.tf",
    ".config/prettier.json",
    ".docker/compose.yml",
    "docs/gh/readme.md",
    "monkey.keyboard",
  ])("allows %s", (path) => {
    expect(isDeniedWorkspaceRelativePath(path)).toBe(false);
  });

  it("judges a real absolute path the same way", () => {
    expect(isDeniedWorkspaceRelativePath("/Users/alice/.config/gh/hosts.yml")).toBe(true);
    expect(isDeniedWorkspaceRelativePath("C:\\Users\\alice\\.aws\\credentials")).toBe(true);
    expect(isDeniedWorkspaceRelativePath("/Users/alice/work/app/src/a.ts")).toBe(false);
  });
});

describe("isDeniedWorkspaceRoot", () => {
  it("denies the home directory and everything above it", () => {
    expect(isDeniedWorkspaceRoot("/Users/alice", context)).toBe(true);
    expect(isDeniedWorkspaceRoot("/Users", context)).toBe(true);
    expect(isDeniedWorkspaceRoot("/", context)).toBe(true);
  });

  it("allows projects below the home directory, including worktrees next to the state", () => {
    expect(isDeniedWorkspaceRoot("/Users/alice/work/app", context)).toBe(false);
    expect(isDeniedWorkspaceRoot("/Users/alice/.t3/worktrees/app/feature", context)).toBe(false);
    expect(isDeniedWorkspaceRoot("/Users/alicia/work", context)).toBe(false);
  });

  it("denies roots inside the server's state or a credential directory", () => {
    expect(isDeniedWorkspaceRoot("/Users/alice/.t3/userdata", context)).toBe(true);
    expect(isDeniedWorkspaceRoot("/Users/alice/.t3/userdata/secrets", context)).toBe(true);
    expect(isDeniedWorkspaceRoot("/Users/alice/work/.ssh", context)).toBe(true);
  });
});

describe("isInsideServerStateDirectory", () => {
  it("matches whole path elements only", () => {
    expect(isInsideServerStateDirectory("/Users/alice/.t3/userdata/state.sqlite", context)).toBe(
      true,
    );
    expect(isInsideServerStateDirectory("/Users/alice/.t3/userdata-other/a", context)).toBe(false);
  });
});
