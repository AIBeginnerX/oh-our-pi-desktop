import { assert, it } from "@effect/vitest";
import { VcsProcessExitError } from "@t3tools/contracts";

import * as AzureDevOpsCli from "../sourceControl/AzureDevOpsCli.ts";
import * as BitbucketApi from "../sourceControl/BitbucketApi.ts";
import * as ForgejoCli from "../sourceControl/ForgejoCli.ts";
import * as GitHubCli from "../sourceControl/GitHubCli.ts";
import * as SourceControlRateLimit from "../sourceControl/SourceControlRateLimit.ts";
import * as GitLabCli from "../sourceControl/GitLabCli.ts";
import { azureDevOpsProviderFailure } from "./AzureDevOpsPullRequestProvider.ts";
import { bitbucketProviderFailure } from "./BitbucketPullRequestProvider.ts";
import { forgejoProviderFailure } from "./ForgejoPullRequestProvider.ts";
import * as GitHubPullRequestCli from "./GitHubPullRequestCli.ts";
import { gitHubProviderFailure } from "./GitHubPullRequestProvider.ts";
import { gitLabProviderFailure } from "./GitLabPullRequestProvider.ts";

const cause = new Error("redacted provider failure");

it("classifies rate limits from every pull-request provider", () => {
  assert.deepStrictEqual(
    gitHubProviderFailure(
      new GitHubCli.GitHubCliRateLimitError({ command: "gh", cwd: "/repo", cause }),
    ),
    { reason: "rate-limited" },
  );
  assert.deepStrictEqual(
    gitLabProviderFailure(
      new GitLabCli.GitLabCliRateLimitError({
        operation: "execute",
        command: "glab",
        cwd: "/repo",
        cause,
      }),
    ),
    { reason: "rate-limited" },
  );
  assert.deepStrictEqual(
    azureDevOpsProviderFailure(
      new AzureDevOpsCli.AzureDevOpsCliRateLimitError({
        operation: "execute",
        command: "az",
        cwd: "/repo",
        argumentCount: 1,
        cause,
      }),
    ),
    { reason: "rate-limited" },
  );
  assert.deepStrictEqual(
    bitbucketProviderFailure(
      new BitbucketApi.BitbucketResponseError({
        operation: "request",
        status: 429,
        responseBodyLength: 0,
        retryAt: 120_000,
      }),
    ),
    { reason: "rate-limited", retryAt: 120_000 },
  );
});

it("keeps GitHub's exact retry time", () => {
  assert.deepStrictEqual(
    gitHubProviderFailure(
      new SourceControlRateLimit.SourceControlRateLimitPausedError({
        provider: "github",
        host: "github.com",
        retryAt: 1_786_802_400_000,
      }),
    ),
    { reason: "rate-limited", retryAt: 1_786_802_400_000 },
  );
});

it("marks only a missing or refused pull request as permanent", () => {
  const permanent = { reason: "failed", permanent: true } as const;
  const temporary = { reason: "failed" } as const;
  const github = { command: "gh", cwd: "/repo", cause } as const;
  assert.deepStrictEqual(
    gitHubProviderFailure(new GitHubCli.GitHubPullRequestNotFoundError(github)),
    permanent,
  );
  for (const reason of ["not-found", "forbidden"] as const)
    assert.deepStrictEqual(
      gitHubProviderFailure(
        new GitHubPullRequestCli.GitHubPullRequestRefusedError({ ...github, reason }),
      ),
      permanent,
    );
  assert.deepStrictEqual(
    gitHubProviderFailure(new GitHubCli.GitHubCliCommandError(github)),
    temporary,
  );

  const glabExit = (failureKind: "not-found" | "command-failed") =>
    gitLabProviderFailure(
      new GitLabCli.GitLabCliCommandError({
        operation: "execute",
        command: "glab",
        cwd: "/repo",
        cause: new VcsProcessExitError({
          operation: "GitLabCli.execute",
          command: "glab",
          cwd: "/repo",
          exitCode: 1,
          detail: "failed",
          failureKind,
        }),
      }),
    );
  assert.deepStrictEqual(glabExit("not-found"), permanent);
  assert.deepStrictEqual(glabExit("command-failed"), temporary);

  const azure = {
    operation: "execute",
    command: "az",
    cwd: "/repo",
    argumentCount: 1,
    cause,
  } as const;
  assert.deepStrictEqual(
    azureDevOpsProviderFailure(new AzureDevOpsCli.AzureDevOpsPullRequestNotFoundError(azure)),
    permanent,
  );
  assert.deepStrictEqual(
    azureDevOpsProviderFailure(new AzureDevOpsCli.AzureDevOpsCommandFailedError(azure)),
    temporary,
  );

  const bitbucket = (status: number) =>
    bitbucketProviderFailure(
      new BitbucketApi.BitbucketResponseError({
        operation: "request",
        status,
        responseBodyLength: 0,
      }),
    );
  assert.deepStrictEqual(bitbucket(403), permanent);
  assert.deepStrictEqual(bitbucket(404), permanent);
  assert.deepStrictEqual(bitbucket(503), temporary);

  const forgejo = (reason: "forbidden" | "not-found" | "invalid-response") =>
    forgejoProviderFailure(
      new ForgejoCli.ForgejoCliError({ command: "tea", cwd: "/repo", detail: "failed", reason }),
    );
  assert.deepStrictEqual(forgejo("forbidden"), permanent);
  assert.deepStrictEqual(forgejo("not-found"), permanent);
  assert.deepStrictEqual(forgejo("invalid-response"), temporary);
});
