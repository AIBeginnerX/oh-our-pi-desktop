import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeScopes } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PersistenceErrors from "../persistence/Errors.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";

import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

/** Pinned so dev-mode cookie tests can assert the port-scoped name. */
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const TEST_SERVER_PORT = 13_773;
const isPairingCredentialIssueError = Schema.is(PairingGrantStore.PairingCredentialIssueError);
const isPersistenceSqlError = Schema.is(PersistenceErrors.PersistenceSqlError);

const makeServerConfigLayer = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        ...overrides,
        // Keep the test server deterministic even when the default test layer
        // changes its development port.
        port: TEST_SERVER_PORT,
      } satisfies ServerConfig.ServerConfig["Service"];
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-server-test-" })));

const makeEnvironmentAuthLayer = (overrides?: Partial<ServerConfig.ServerConfig["Service"]>) =>
  EnvironmentAuth.layer.pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.identityLayer),
    Layer.provide(makeServerConfigLayer(overrides)),
  );

const makeCookieRequest = (
  cookieName: string,
  sessionToken: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {
      [cookieName]: sessionToken,
    },
    headers: {},
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

const makeBearerRequest = (
  token: string,
): Parameters<EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {},
    headers: {
      authorization: `Bearer ${token}`,
    },
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];

const requestMetadata = {
  deviceType: "desktop" as const,
  os: "macOS",
  browser: "Chrome",
  ipAddress: "192.168.1.23",
};

it.layer(NodeServices.layer)("EnvironmentAuth.layer", (it) => {
  it.effect("uses the reusable dev cookie without overriding a normal scoped cookie", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const devExchange = yield* serverAuth.createBrowserSession(token, requestMetadata);
      const pairing = yield* serverAuth.issuePairingCredential({ scopes: ["orchestration:read"] });
      const scopedExchange = yield* serverAuth.createBrowserSession(
        pairing.credential,
        requestMetadata,
      );
      const request = {
        cookies: {
          [sessions.cookieName]: scopedExchange.sessionToken,
          [devExchange.cookieName ?? "missing"]: devExchange.sessionToken,
        },
        headers: {},
      } as unknown as Parameters<
        EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
      >[0];

      const authenticated = yield* serverAuth.authenticateHttpRequest(request);
      expect(devExchange.cookieName).toMatch(/^t3_dev_session_/);
      expect(devExchange.expireNormalCookie).toBe(true);
      expect(authenticated.scopes).toEqual(["orchestration:read"]);
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("does not fall back to the dev cookie after a normal cookie is rejected", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const devExchange = yield* serverAuth.createBrowserSession(token, requestMetadata);
      const pairing = yield* serverAuth.issuePairingCredential({ scopes: ["orchestration:read"] });
      const scopedExchange = yield* serverAuth.createBrowserSession(
        pairing.credential,
        requestMetadata,
      );
      const scoped = yield* sessions.verify(scopedExchange.sessionToken);
      yield* sessions.revoke(scoped.sessionId);
      const request = {
        cookies: {
          [sessions.cookieName]: scopedExchange.sessionToken,
          [devExchange.cookieName ?? "missing"]: devExchange.sessionToken,
        },
        headers: {},
      } as unknown as Parameters<
        EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
      >[0];

      const error = yield* Effect.flip(serverAuth.authenticateHttpRequest(request));
      expect(error._tag).toBe("ServerAuthInvalidCredentialError");
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("does not use the dev cookie when Authorization is invalid or empty", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const devExchange = yield* serverAuth.createBrowserSession(token, requestMetadata);
      for (const authorization of ["Bearer invalid", ""] as const) {
        const request = {
          cookies: { [devExchange.cookieName ?? "missing"]: devExchange.sessionToken },
          headers: { authorization },
        } as unknown as Parameters<
          EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
        >[0];
        const error = yield* Effect.flip(serverAuth.authenticateHttpRequest(request));
        expect(EnvironmentAuth.isServerAuthCredentialError(error)).toBe(true);
      }
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("exchanges the reusable dev token for a local scoped OAuth session", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const exchanged = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        token,
        ["orchestration:read"],
        requestMetadata,
      );

      expect(exchanged.access_token).not.toBe(token);
      expect(exchanged.scope).toBe("orchestration:read");
      const dpop = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        token,
        ["orchestration:read"],
        requestMetadata,
        { proofKeyThumbprint: "test-proof-key" },
      );
      expect(dpop.access_token).not.toBe(token);
      expect(dpop.access_token).not.toBe(exchanged.access_token);
      expect(dpop.token_type).toBe("DPoP");
      expect(dpop.scope).toBe("orchestration:read");

      const secondBearer = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        token,
        ["orchestration:read"],
        requestMetadata,
      );
      const firstSession = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(exchanged.access_token),
      );
      const secondSession = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(secondBearer.access_token),
      );
      expect(firstSession.subject).toBe("reusable-dev-token-child");
      expect(secondSession.subject).toBe("reusable-dev-token-child");
      expect((yield* sessions.verify(token)).subject).toBe("reusable-dev-token");
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("uses a one-time startup credential after local dev token revocation", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const initial = yield* serverAuth.issueStartupPairingCredential();
      const seeded = yield* sessions.verify(token);

      yield* sessions.revoke(seeded.sessionId);
      const recovery = yield* serverAuth.issueStartupPairingCredential();

      expect(initial.credential).toBe(token);
      expect(recovery.credential).not.toBe(token);
      expect((yield* Effect.flip(sessions.verify(token)))._tag).toBe("SessionTokenRevokedError");
      expect(
        (yield* serverAuth.createBrowserSession(recovery.credential, requestMetadata)).response,
      ).toMatchObject({ authenticated: true, scopes: AuthAdministrativeScopes });
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("keeps the pairing issue error as the immediate recovery failure", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const sql = yield* SqlClient.SqlClient;
      const token = "reusable-dev-auth-token-that-is-long-enough";
      const seeded = yield* sessions.verify(token);

      yield* sessions.revoke(seeded.sessionId);
      yield* sql`
        CREATE TRIGGER reject_startup_pairing_link
        BEFORE INSERT ON auth_pairing_links
        BEGIN
          SELECT RAISE(ABORT, 'startup pairing insert rejected');
        END
      `;

      const error = yield* Effect.flip(serverAuth.issueStartupPairingCredential());

      expect(error._tag).toBe("ServerAuthPairingLinkCreationError");
      expect(isPairingCredentialIssueError(error.cause)).toBe(true);
      if (isPairingCredentialIssueError(error.cause)) {
        expect(isPersistenceSqlError(error.cause.cause)).toBe(true);
      }
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          mode: "web",
          devUrl: new URL("http://127.0.0.1:5173"),
          devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
        }),
      ),
    ),
  );

  it.effect("classifies invalid bootstrap credential failures for the HTTP boundary", () =>
    Effect.sync(() => {
      const error = EnvironmentAuth.toBootstrapExchangeError(
        new PairingGrantStore.UnknownBootstrapCredentialError({}),
      );

      expect(error._tag).toBe("ServerAuthInvalidCredentialError");
    }),
  );

  it.effect("maps unexpected bootstrap failures to 500", () =>
    Effect.sync(() => {
      const cause = new PairingGrantStore.BootstrapCredentialConsumeError({
        cause: new Error("sqlite is unavailable"),
      });
      const error = EnvironmentAuth.toBootstrapExchangeError(cause);

      expect(error._tag).toBe("ServerAuthBootstrapCredentialValidationError");
      expect(error.message).toBe("Failed to validate bootstrap credential.");
      if (error._tag === "ServerAuthBootstrapCredentialValidationError") {
        expect(error.cause).toBe(cause);
      }
    }),
  );

  it.effect("issues standard pairing credentials when full access is chosen", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;

      const pairingCredential = yield* serverAuth.issuePairingCredential({ fullAccess: true });
      const exchanged = yield* serverAuth.createBrowserSession(
        pairingCredential.credential,
        requestMetadata,
      );
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
      );

      expect(verified.sessionId.length).toBeGreaterThan(0);
      expect(verified.scopes).toEqual([
        "orchestration:read",
        "orchestration:operate",
        "terminal:operate",
        "review:write",
        "relay:read",
      ]);
      expect(verified.subject).toBe("one-time-token");
      expect(verified.runtimeModeCeiling).toBeUndefined();
      expect(pairingCredential.fullAccess).toBe(true);
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  describe("remote device pairing limits", () => {
    const restrictedScopes = [
      "orchestration:read",
      "orchestration:operate",
      "review:write",
      "relay:read",
    ];

    it.effect("pairs a device with the auto ceiling and no terminal scope by default", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;

        for (const input of [undefined, { fullAccess: false }]) {
          const pairing = yield* serverAuth.issuePairingCredential(input);
          expect(pairing.fullAccess).toBe(false);
          const exchanged = yield* serverAuth.createBrowserSession(
            pairing.credential,
            requestMetadata,
          );
          const request = makeCookieRequest(sessions.cookieName, exchanged.sessionToken);
          const verified = yield* serverAuth.authenticateHttpRequest(request);
          const state = yield* serverAuth.getSessionState(request);
          const listed = (yield* serverAuth.listSessions()).find(
            (entry) => entry.sessionId === verified.sessionId,
          );

          expect(verified.scopes).toEqual(restrictedScopes);
          expect(verified.runtimeModeCeiling).toBe("auto");
          expect(exchanged.response.runtimeModeCeiling).toBe("auto");
          expect(state).toMatchObject({ authenticated: true, runtimeModeCeiling: "auto" });
          expect(listed?.runtimeModeCeiling).toBe("auto");
        }
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("keeps a read-only request read-only and still limits its ceiling", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });
        const exchanged = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const verified = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
        );

        expect(verified.scopes).toEqual(["orchestration:read"]);
        expect(verified.runtimeModeCeiling).toBe("auto");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("carries the ceiling through bearer exchange and refuses to widen it by scope", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairing = yield* serverAuth.issuePairingCredential();
        const widening = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            pairing.credential,
            ["terminal:operate"],
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(widening._tag).toBe("ServerAuthScopeNotGrantedError");

        const next = yield* serverAuth.issuePairingCredential();
        const issued = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          next.credential,
          undefined,
          requestMetadata,
        );
        const verified = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(issued.access_token),
        );
        expect(verified.runtimeModeCeiling).toBe("auto");
        expect(verified.scopes).not.toContain("terminal:operate");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    const standardRequest = [
      "orchestration:read",
      "orchestration:operate",
      "terminal:operate",
      "review:write",
      "relay:read",
    ] as const;

    it.effect("drops only terminal access from a standard scope request on a limited link", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairing = yield* serverAuth.issuePairingCredential();
        const issued = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          standardRequest,
          requestMetadata,
        );
        const verified = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(issued.access_token),
        );
        expect(issued.scope).toBe(restrictedScopes.join(" "));
        expect(verified.scopes).toEqual(restrictedScopes);
        expect(verified.runtimeModeCeiling).toBe("auto");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("still rejects other excess scopes on a limited link", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairing = yield* serverAuth.issuePairingCredential();
        const error = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            pairing.credential,
            [...standardRequest, "access:write"],
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(error._tag).toBe("ServerAuthScopeNotGrantedError");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect(
      "issues a read-only link only the read scope when asked for the standard scopes",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const pairing = yield* serverAuth.issuePairingCredential({
            scopes: ["orchestration:read"],
          });
          const issued = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            pairing.credential,
            standardRequest,
            requestMetadata,
          );
          const verified = yield* serverAuth.authenticateHttpRequest(
            makeBearerRequest(issued.access_token),
          );
          expect(issued.scope).toBe("orchestration:read");
          expect(verified.scopes).toEqual(["orchestration:read"]);
        }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("issues the intersection for a standard subset and rejects an empty one", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairing = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read", "review:write"],
        });
        const issued = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          ["orchestration:read", "orchestration:operate"],
          requestMetadata,
        );
        expect(issued.scope).toBe("orchestration:read");

        const other = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });
        const error = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            other.credential,
            ["orchestration:operate"],
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(error._tag).toBe("ServerAuthScopeNotGrantedError");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("keeps a full-access link granting the whole standard scope request", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const pairing = yield* serverAuth.issuePairingCredential({ fullAccess: true });
        const issued = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          standardRequest,
          requestMetadata,
        );
        const verified = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(issued.access_token),
        );
        expect(verified.scopes).toEqual([...standardRequest]);
        expect(verified.runtimeModeCeiling).toBeUndefined();
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("keeps the ceiling on a WebSocket ticket, which names only the session", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential();
        const exchange = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const verified = yield* sessions.verify(exchange.sessionToken);
        const ticket = yield* serverAuth.issueWebSocketTicket(verified);
        const viaTicket = yield* serverAuth.authenticateWebSocketUpgrade({
          cookies: {},
          headers: { host: "127.0.0.1:13773" },
          url: `/ws?wsTicket=${encodeURIComponent(ticket.ticket)}`,
        } as never);

        expect(viaTicket.sessionId).toBe(verified.sessionId);
        expect(viaTicket.runtimeModeCeiling).toBe("auto");
        expect(viaTicket.scopes).not.toContain("terminal:operate");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("never limits the owner's startup token or the desktop bootstrap session", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;

        const startup = yield* serverAuth.issueStartupPairingCredential();
        const startupSession = yield* serverAuth.createBrowserSession(
          startup.credential,
          requestMetadata,
        );
        const startupVerified = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, startupSession.sessionToken),
        );
        expect(startupVerified.runtimeModeCeiling).toBeUndefined();
        expect(startupVerified.scopes).toContain("terminal:operate");

        const desktop = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          "desktop-bootstrap-token",
          undefined,
          requestMetadata,
        );
        const desktopVerified = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(desktop.access_token),
        );
        expect(desktopVerified.runtimeModeCeiling).toBeUndefined();
        expect(desktopVerified.scopes).toContain("terminal:operate");
      }).pipe(
        Effect.provide(
          makeEnvironmentAuthLayer({ desktopBootstrapToken: "desktop-bootstrap-token" }),
        ),
      ),
    );

    it.effect("lists an unredeemed link with the access it will grant", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const restricted = yield* serverAuth.issuePairingCredential();
        const full = yield* serverAuth.issuePairingCredential({ fullAccess: true });
        const links = yield* serverAuth.listPairingLinks();

        expect(links.find((link) => link.id === restricted.id)).toMatchObject({
          fullAccess: false,
          scopes: restrictedScopes,
        });
        expect(links.find((link) => link.id === full.id)?.fullAccess).toBe(true);
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("does not let a limited pairing code approve an MCP client above its ceiling", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const limited = yield* serverAuth.issuePairingCredential();
        const refused = yield* serverAuth
          .consumeMcpApprovalCode(limited.credential, "full-access")
          .pipe(Effect.flip);
        expect(refused).toMatchObject({ reason: "insufficient_scope" });

        const withinCeiling = yield* serverAuth.issuePairingCredential();
        yield* serverAuth.consumeMcpApprovalCode(withinCeiling.credential, "auto");

        const full = yield* serverAuth.issuePairingCredential({ fullAccess: true });
        yield* serverAuth.consumeMcpApprovalCode(full.credential, "full-access");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("keeps an MCP client's own ceiling unchanged", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        for (const access of ["approval-required", "auto", "full-access"] as const) {
          const issued = yield* serverAuth.issueMcpClientSession({
            label: "Claude Code",
            access,
            client: { deviceType: "bot" },
          });
          const client = yield* serverAuth.authenticateMcpClient(makeBearerRequest(issued.token));
          expect(client.access).toBe(access);
        }
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );
  });

  it.effect("prefers a bearer token over a stale legacy cookie", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const bearer = yield* serverAuth.issueSession();
      const verified = yield* serverAuth.authenticateHttpRequest({
        cookies: { [sessions.legacyCookieName ?? "t3_session"]: "stale" },
        headers: { authorization: `Bearer ${bearer.token}` },
      } as never);

      expect(verified.sessionId).toBe(bearer.sessionId);
    }).pipe(Effect.provide(makeEnvironmentAuthLayer({ mode: "web", host: "192.168.1.50" }))),
  );

  it.effect("does not exchange ordinary pairing grants for administrative access tokens", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential();

      const error = yield* serverAuth
        .exchangeBootstrapCredentialForAccessToken(
          pairingCredential.credential,
          ["orchestration:read", "access:write"],
          requestMetadata,
        )
        .pipe(Effect.flip);

      expect(error._tag).toBe("ServerAuthScopeNotGrantedError");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("inherits a constrained pairing grant when token exchange omits scope", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential({
        scopes: ["orchestration:read"],
      });

      const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        pairingCredential.credential,
        undefined,
        requestMetadata,
      );

      expect(token.scope).toBe("orchestration:read");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  describe("view-and-suggest pairing", () => {
    const suggestScopes = ["orchestration:read", "orchestration:propose"] as const;

    it.effect("gives a propose link read and propose, never more", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const cases = [
          { requested: undefined, expected: [...suggestScopes] },
          { requested: [...suggestScopes], expected: [...suggestScopes] },
          { requested: ["orchestration:read"], expected: ["orchestration:read"] },
        ] as const;
        for (const { requested, expected } of cases) {
          const link = yield* serverAuth.issuePairingCredential({
            scopes: suggestScopes,
            label: "Kitchen iPad",
          });
          const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            link.credential,
            requested === undefined ? undefined : [...requested],
            requestMetadata,
          );
          const session = yield* serverAuth.authenticateHttpRequest(
            makeBearerRequest(token.access_token),
          );
          expect([...session.scopes].toSorted()).toEqual([...expected].toSorted());
        }
        // Clients ask for the standard scopes; the link narrows that to what it holds, and
        // asking to operate is what brings propose in. Operate itself is never issued.
        const standardAsk = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          (yield* serverAuth.issuePairingCredential({ scopes: suggestScopes, label: "iPad" }))
            .credential,
          ["orchestration:read", "orchestration:operate", "terminal:operate"],
          requestMetadata,
        );
        expect(standardAsk.scope.split(" ").toSorted()).toEqual([...suggestScopes].toSorted());
        const widening = yield* serverAuth
          .exchangeBootstrapCredentialForAccessToken(
            (yield* serverAuth.issuePairingCredential({ scopes: suggestScopes, label: "iPad" }))
              .credential,
            ["access:write"],
            requestMetadata,
          )
          .pipe(Effect.flip);
        expect(widening._tag).toBe("ServerAuthScopeNotGrantedError");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("never grants propose to a link that did not carry it", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        for (const fullAccess of [false, true]) {
          const link = yield* serverAuth.issuePairingCredential({ fullAccess });
          const refused = yield* serverAuth
            .exchangeBootstrapCredentialForAccessToken(
              link.credential,
              ["orchestration:propose"],
              requestMetadata,
            )
            .pipe(Effect.flip);
          expect(refused._tag).toBe("ServerAuthScopeNotGrantedError");
          const link2 = yield* serverAuth.issuePairingCredential({ fullAccess });
          const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
            link2.credential,
            ["orchestration:read", "orchestration:operate"],
            requestMetadata,
          );
          expect(token.scope.split(" ")).not.toContain("orchestration:propose");
        }
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect(
      "refuses a propose link without a label, with extra scopes, or with full access",
      () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const refusals = [
            { scopes: suggestScopes },
            { scopes: suggestScopes, label: "   " },
            { scopes: suggestScopes, label: "iPad", fullAccess: true },
            { scopes: [...suggestScopes, "orchestration:operate"] as const, label: "iPad" },
            { scopes: ["orchestration:propose"] as const, label: "iPad" },
          ] as const;
          for (const input of refusals) {
            const error = yield* serverAuth
              .issuePairingCredential({ ...input, scopes: [...input.scopes] })
              .pipe(Effect.flip);
            expect(error._tag).toBe("ServerAuthPairingLinkCreationError");
          }
        }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("never issues operate to a propose link, whatever the exchange asks for", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const link = yield* serverAuth.issuePairingCredential({
          scopes: suggestScopes,
          label: "Kitchen iPad",
        });
        // Asking for operate alone is how a client asks for what it may do; the link narrows
        // that to the one scope it holds, so the session can propose and nothing else.
        const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          link.credential,
          ["orchestration:operate"],
          requestMetadata,
        );
        expect(token.scope).toBe("orchestration:propose");
        const session = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(token.access_token),
        );
        expect(session.scopes).not.toContain("orchestration:operate");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("refuses a device name that is long, multi-line or has invisible characters", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const refused = [
          "x".repeat(65),
          "한".repeat(65),
          "Kitchen\niPad",
          "Kitchen\tiPad",
          "Kitchen\u200BiPad",
          "Kitchen\u2800iPad",
          "Kitchen\u3164iPad",
          "Kitchen\u034FiPad",
          "Kitchen\u0378iPad",
          "Kitchen\u00A0iPad",
          "iPad\u202Efdp",
        ];
        for (const label of refused) {
          const error = yield* serverAuth
            .issuePairingCredential({ scopes: suggestScopes, label })
            .pipe(Effect.flip);
          expect(error._tag, encodeJson(label)).toBe("ServerAuthPairingLinkCreationError");
        }
        // Names a person would type still work, at the length limit too, and a leading slash
        // is not a command in a name.
        for (const label of ["x".repeat(64), "주방 아이패드", "/slash iPad", "Kim's iPad (2)"]) {
          const link = yield* serverAuth.issuePairingCredential({ scopes: suggestScopes, label });
          expect(link.label).toBe(label);
        }
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );

    it.effect("names the session after the link, not after the connecting client", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const link = yield* serverAuth.issuePairingCredential({
          scopes: suggestScopes,
          label: "Kitchen iPad",
        });
        const token = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
          link.credential,
          undefined,
          { ...requestMetadata, label: "Owner's MacBook" },
        );
        const session = yield* serverAuth.authenticateHttpRequest(
          makeBearerRequest(token.access_token),
        );
        const listed = (yield* serverAuth.listSessions()).find(
          (entry) => entry.sessionId === session.sessionId,
        );
        expect(listed?.client.label).toBe("Kitchen iPad");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
    );
  });

  it.effect("rotates desktop bearer sessions without accumulating authorized clients", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const browser = yield* serverAuth.createBrowserSession(
        "desktop-bootstrap-token",
        requestMetadata,
      );
      const browserSession = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(sessions.cookieName, browser.sessionToken),
      );
      const staleSessions = yield* Effect.forEach([1, 2, 3], () =>
        sessions.issue({ subject: "desktop-bootstrap", method: "bearer-access-token" }),
      );
      const pairing = yield* serverAuth.issuePairingCredential();
      const paired = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        pairing.credential,
        undefined,
        { ...requestMetadata, label: "T3 Code Desktop" },
      );
      const first = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        "desktop-bootstrap-token",
        undefined,
        requestMetadata,
      );
      const firstSession = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(first.access_token),
      );
      const second = yield* serverAuth.exchangeBootstrapCredentialForAccessToken(
        "desktop-bootstrap-token",
        undefined,
        requestMetadata,
      );

      const active = yield* serverAuth.listSessions();
      const firstError = yield* serverAuth
        .authenticateHttpRequest(makeBearerRequest(first.access_token))
        .pipe(Effect.flip);
      const secondSession = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(second.access_token),
      );

      expect(active).toHaveLength(3);
      expect(active.map((entry) => entry.sessionId)).toContain(browserSession.sessionId);
      expect(active.map((entry) => entry.sessionId)).toContain(secondSession.sessionId);
      expect(active.map((entry) => entry.sessionId)).not.toContain(firstSession.sessionId);
      expect(firstError._tag).toBe("ServerAuthInvalidCredentialError");
      for (const stale of staleSessions) {
        const error = yield* sessions.verify(stale.token).pipe(Effect.flip);
        expect(error._tag).toBe("SessionTokenRevokedError");
      }
      const pairedSession = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(paired.access_token),
      );
      expect(pairedSession.subject).toBe("one-time-token");
      expect(active.map((entry) => entry.sessionId)).toContain(pairedSession.sessionId);
    }).pipe(
      Effect.provide(
        makeEnvironmentAuthLayer({
          desktopBootstrapToken: "desktop-bootstrap-token",
        }),
      ),
    ),
  );

  it.effect("keeps user-issued administrative pairing links manageable", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential({
        scopes: AuthAdministrativeScopes,
      });
      const listedPairingLinks = yield* serverAuth.listPairingLinks();

      expect(
        listedPairingLinks.find((pairingLink) => pairingLink.id === pairingCredential.id)?.subject,
      ).toBe("one-time-token");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect("issues startup pairing URLs that bootstrap administrative sessions", () =>
    Effect.gen(function* () {
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;

      const pairingUrl = yield* serverAuth.issueStartupPairingUrl("http://127.0.0.1:3773");
      const token = new URLSearchParams(new URL(pairingUrl).hash.slice(1)).get("token");
      const listedPairingLinks = yield* serverAuth.listPairingLinks();
      expect(token).toBeTruthy();
      expect(
        listedPairingLinks.some(
          (pairingLink) => pairingLink.subject === "administrative-bootstrap",
        ),
      ).toBe(false);

      const exchanged = yield* serverAuth.createBrowserSession(token ?? "", requestMetadata);
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(sessions.cookieName, exchanged.sessionToken),
      );

      expect(verified.scopes).toEqual([
        "orchestration:read",
        "orchestration:operate",
        "terminal:operate",
        "review:write",
        "relay:read",
        "access:read",
        "access:write",
        "relay:write",
      ]);
      expect(verified.subject).toBe("administrative-bootstrap");
    }).pipe(Effect.provide(makeEnvironmentAuthLayer())),
  );

  it.effect(
    "lists pairing links and revokes other sessions while keeping the administrative session",
    () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;

        const administrativeExchange = yield* serverAuth.createBrowserSession(
          "desktop-bootstrap-token",
          requestMetadata,
        );
        const administrativeSession = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, administrativeExchange.sessionToken),
        );
        const pairingCredential = yield* serverAuth.issuePairingCredential({
          label: "Julius iPhone",
        });
        const listedPairingLinks = yield* serverAuth.listPairingLinks();
        const clientExchange = yield* serverAuth.createBrowserSession(
          pairingCredential.credential,
          {
            ...requestMetadata,
            deviceType: "mobile",
            os: "iOS",
            browser: "Safari",
            ipAddress: "192.168.1.88",
          },
        );
        const clientSession = yield* serverAuth.authenticateHttpRequest(
          makeCookieRequest(sessions.cookieName, clientExchange.sessionToken),
        );
        const clientsBeforeRevoke = yield* serverAuth.listClientSessions(
          administrativeSession.sessionId,
        );
        const revokedCount = yield* serverAuth.revokeOtherClientSessions(
          administrativeSession.sessionId,
        );
        const clientsAfterRevoke = yield* serverAuth.listClientSessions(
          administrativeSession.sessionId,
        );

        expect(listedPairingLinks.map((entry) => entry.id)).toContain(pairingCredential.id);
        expect(listedPairingLinks.find((entry) => entry.id === pairingCredential.id)?.label).toBe(
          "Julius iPhone",
        );
        expect(clientsBeforeRevoke).toHaveLength(2);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === administrativeSession.sessionId)
            ?.current,
        ).toBe(true);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.current,
        ).toBe(false);
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
            .label,
        ).toBe("Julius iPhone");
        expect(
          clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
            .deviceType,
        ).toBe("mobile");
        expect(revokedCount).toBe(1);
        expect(clientsAfterRevoke).toHaveLength(1);
        expect(clientsAfterRevoke[0]?.sessionId).toBe(administrativeSession.sessionId);
      }).pipe(
        Effect.provide(
          makeEnvironmentAuthLayer({
            desktopBootstrapToken: "desktop-bootstrap-token",
          }),
        ),
      ),
  );

  describe("WebSocket upgrade origin check", () => {
    type UpgradeRequest = Parameters<
      EnvironmentAuth.EnvironmentAuth["Service"]["authenticateWebSocketUpgrade"]
    >[0];
    const makeUpgradeRequest = (input: {
      readonly cookies?: Record<string, string>;
      readonly headers?: Record<string, string>;
      readonly url?: string;
    }) =>
      ({
        cookies: input.cookies ?? {},
        headers: { host: "127.0.0.1:13773", ...input.headers },
        url: input.url ?? "/ws",
      }) as unknown as UpgradeRequest;
    const webConfig = {
      mode: "web" as const,
      devUrl: new URL("http://127.0.0.1:5173"),
      devAllowedOrigins: ["https://host.example.ts.net"],
    };

    it.effect("rejects a cookie upgrade from a foreign origin", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });
        const exchange = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const exit = yield* Effect.exit(
          serverAuth.authenticateWebSocketUpgrade(
            makeUpgradeRequest({
              cookies: { [sessions.cookieName]: exchange.sessionToken },
              headers: { origin: "http://127.0.0.1:9999" },
            }),
          ),
        );
        expect(exit._tag).toBe("Failure");
      }).pipe(Effect.provide(makeEnvironmentAuthLayer(webConfig))),
    );

    for (const [label, origin] of [
      ["same origin as Host", "http://127.0.0.1:13773"],
      ["dev origin", "http://127.0.0.1:5173"],
      ["configured dev origin", "https://host.example.ts.net"],
      ["desktop renderer origin", "t3code://app"],
      ["no Origin header", undefined],
    ] as const) {
      it.effect(`accepts a cookie upgrade from ${label}`, () =>
        Effect.gen(function* () {
          const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const pairing = yield* serverAuth.issuePairingCredential({
            scopes: ["orchestration:read"],
          });
          const exchange = yield* serverAuth.createBrowserSession(
            pairing.credential,
            requestMetadata,
          );
          const session = yield* serverAuth.authenticateWebSocketUpgrade(
            makeUpgradeRequest({
              cookies: { [sessions.cookieName]: exchange.sessionToken },
              headers: origin === undefined ? {} : { origin },
            }),
          );
          expect(session.scopes).toEqual(["orchestration:read"]);
        }).pipe(Effect.provide(makeEnvironmentAuthLayer(webConfig))),
      );
    }

    const cookieUpgradeExit = (headers: Record<string, string>) =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });
        const exchange = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        return yield* Effect.exit(
          serverAuth.authenticateWebSocketUpgrade(
            makeUpgradeRequest({
              cookies: { [sessions.cookieName]: exchange.sessionToken },
              headers,
            }),
          ),
        );
      });

    for (const [label, headers, accepted] of [
      [
        "origin matching X-Forwarded-Host",
        { origin: "https://app.example.com", "x-forwarded-host": "app.example.com" },
        true,
      ],
      [
        "origin matching the first X-Forwarded-Host entry",
        {
          origin: "https://app.example.com",
          "x-forwarded-host": "app.example.com, proxy.internal",
        },
        true,
      ],
      [
        "origin matching Forwarded host",
        {
          origin: "https://app.example.com",
          forwarded: 'for=1.2.3.4;host="app.example.com";proto=https',
        },
        true,
      ],
      [
        "origin not matching X-Forwarded-Host",
        { origin: "https://evil.example", "x-forwarded-host": "app.example.com" },
        false,
      ],
      [
        "origin not matching Forwarded host",
        { origin: "https://evil.example", forwarded: "host=app.example.com" },
        false,
      ],
      [
        "Sec-Fetch-Site same-origin behind a proxy that rewrote Host",
        { origin: "https://app.example.com", "sec-fetch-site": "same-origin" },
        true,
      ],
      [
        "Sec-Fetch-Site same-site",
        { origin: "https://evil.example", "sec-fetch-site": "same-site" },
        false,
      ],
      [
        "Sec-Fetch-Site cross-site",
        { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        false,
      ],
      ["Sec-Fetch-Site none", { origin: "https://evil.example", "sec-fetch-site": "none" }, false],
    ] as const) {
      it.effect(`${accepted ? "accepts" : "rejects"} a cookie upgrade with ${label}`, () =>
        Effect.gen(function* () {
          const exit = yield* cookieUpgradeExit(headers);
          expect(exit._tag).toBe(accepted ? "Success" : "Failure");
        }).pipe(Effect.provide(makeEnvironmentAuthLayer(webConfig))),
      );
    }

    it.effect("rejects a dev-cookie upgrade from a foreign origin", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const exchange = yield* serverAuth.createBrowserSession(
          "reusable-dev-auth-token-that-is-long-enough",
          requestMetadata,
        );
        const exit = yield* Effect.exit(
          serverAuth.authenticateWebSocketUpgrade(
            makeUpgradeRequest({
              cookies: { [exchange.cookieName ?? "missing"]: exchange.sessionToken },
              headers: { origin: "http://evil.example" },
            }),
          ),
        );
        expect(exit._tag).toBe("Failure");
      }).pipe(
        Effect.provide(
          makeEnvironmentAuthLayer({
            ...webConfig,
            devAuthToken: Redacted.make("reusable-dev-auth-token-that-is-long-enough"),
          }),
        ),
      ),
    );

    it.effect("keeps ticket and bearer upgrades independent of Origin", () =>
      Effect.gen(function* () {
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const pairing = yield* serverAuth.issuePairingCredential({
          scopes: ["orchestration:read"],
        });
        const exchange = yield* serverAuth.createBrowserSession(
          pairing.credential,
          requestMetadata,
        );
        const verified = yield* sessions.verify(exchange.sessionToken);
        const ticket = yield* serverAuth.issueWebSocketTicket(verified);
        const viaTicket = yield* serverAuth.authenticateWebSocketUpgrade(
          makeUpgradeRequest({
            url: `/ws?wsTicket=${encodeURIComponent(ticket.ticket)}`,
            headers: { origin: "http://evil.example" },
          }),
        );
        const viaBearer = yield* serverAuth.authenticateWebSocketUpgrade(
          makeUpgradeRequest({
            headers: {
              origin: "http://evil.example",
              authorization: `Bearer ${exchange.sessionToken}`,
            },
          }),
        );
        expect(viaTicket.sessionId).toBe(verified.sessionId);
        expect(viaBearer.sessionId).toBe(verified.sessionId);
      }).pipe(Effect.provide(makeEnvironmentAuthLayer(webConfig))),
    );
  });
});
