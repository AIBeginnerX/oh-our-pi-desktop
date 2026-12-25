# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. The
environment owns providers, execution, files, and durable state. Direct access,
Tailscale, SSH, and OOP Connect change how the client reaches that server; they do
not introduce another execution model. See
[remote access](../user/remote-access.md) for setup.

## Identity is independent of the route

An environment keeps its ID across server restarts and endpoint changes. Saved
connections are local to a client profile; the server's identity and state are
not. A repository identity can correlate clones across environments, but never
routes work between them. A project and its threads belong to one environment.

[Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts)
must publish a complete ID atomically. Repair of an empty ID file retains a
recovery file so concurrent or delayed initializers choose the same winner.
Removing that recovery state as ordinary temporary-file cleanup can change the
identity underneath an already-running server.

Advertised endpoints are reachability hints. Only the connecting device can
prove that a route works. In particular, a host's loopback address refers to a
different machine when another device opens it. Endpoint selection must not
silently fall back to loopback when a shareable endpoint is unavailable.

## The gateway forwards other environments through the host

A phone reaches one host server through the relay, but the desktop may have other
environments registered whose route only the desktop can use, such as an SSH `-L`
forward bound to the desktop's loopback. The host server therefore forwards each
registered upstream under `/_gw/<environmentId>/` ([gateway](../../apps/server/src/gateway/Gateway.ts)),
so the environment keeps its identity while the route to it changes. The desktop
publishes upstreams on start and the host keeps them in memory only, because the
forwarded ports change per connection. Clients authenticate to the host alone; the
host injects the upstream bearer and never returns it.

## A paired device's runtime mode ceiling travels with its session

A pairing link made without full access issues a session with a runtime mode ceiling (`auto`) and
without `terminal:operate`; the ceiling lives on the session record, not in the client. The server
applies it at each entry point that can make an agent act: orchestration commands, settings
patches, crew retries, and assistant-room sends ([policy](../../apps/server/src/auth/RuntimeModeCeilingPolicy.ts)).
A request that creates or sets a mode is lowered to the ceiling; one that would move a thread already
running above it fails with `RuntimeModeCeilingError`. Commands the server issues for itself bypass the
policy, so any new path that takes a client request and starts agent work must go through it. The
desktop's own session and sessions paired with full access have no ceiling, and sessions created before
the ceiling existed stay unlimited until re-paired.

A session with a ceiling is also confined in what it may change. It writes files and runs git only
in a registered project or thread worktree, never under `.git` or onto a root `HEAD`; it creates
projects only under the owner's `addProjectBaseDirectory`; and a settings patch may touch only the
keys the policy lists as harmless, so provider executables, environment, home paths, standing agent
instructions, and the cloud link stay as the owner set them.

The ceiling is a default policy for paired devices, not a security boundary. A limited session can
still approve an agent's requests, edit ordinary files in a project (scripts, hooks tracked in the
tree, `AGENTS.md`, project memories), and read any path, so whoever holds the session can get code
to run on the host. The RPC surface was built for a client that is the owner; treat every RPC that
writes outside the orchestration commands as unreviewed for limited sessions until it goes through
the policy.

## A session without `orchestration:operate` only reads

A session that lacks `orchestration:operate` is the tier meant to survive theft: nothing it can call
starts a process an attacker steers, and nothing it reads holds a credential. The RPC scope table
([RpcAuthorization](../../apps/server/src/auth/RpcAuthorization.ts)) carries most of this, since a new
RPC does not compile until it is given a scope. Read RPCs are narrowed on top of that:

- Files pass one policy ([readOnlySessionFilePolicy](../../apps/server/src/workspace/readOnlySessionFilePolicy.ts)):
  no `.git`, no credential-shaped names, nothing git ignores, nothing through a symlink or inside a
  nested repository, and nothing when git cannot answer. Listing, search, review diffs, and asset
  URLs apply the same policy, and search fills its limit only from files that pass.
- Settings and provider status go through an allowlist projection
  ([readOnlyConfigProjection](../../apps/server/src/readOnlyConfigProjection.ts)); a new setting is
  withheld until it is listed there.
- The gateway, repository lookup, the device RPCs and device-hub routes (every method, GET
  included), the assistant inbox, and the assistant room timeline need `operate`. The inbox holds a
  conversation with an outside service and subscribing runs the connector program with the host's
  credentials; device state names the host's SSH hosts and quotes their output.
- Pull requests are served through `restrictToOwnRepository`, which refuses any repository but the
  registered project's own, so a reference that names a host cannot reach another repository the
  host's login can see. Its diff shows committed content as is, and a turn's changed-file list
  still names files the diff leaves out.

The token exchange issues the intersection of the standard scopes a client asks for and what its
pairing link grants, so a read-only link connects from any client. Stored and received scope lists
drop scope names this build does not know, so a later scope does not break an older build.

## A suggestion waits outside the thread until a session that can operate approves it

A session with `orchestration:propose` and without `operate` can offer message text for a thread. The
text is stored apart from the thread's history
([ThreadProposals](../../apps/server/src/persistence/ThreadProposals.ts)); nothing that stores it
writes an event, message, activity, or projection row, so it reaches no agent context, summary, or
MCP read before approval. Only an approval turns it into an ordinary user message that starts a turn.

The approval path keeps these invariants:

- The server starts the turn from the stored text, never from text the approving client sends.
- A suggestion starts at most one turn: a single claim moves it from `pending` to `accepting`.
- The thread must be idle and in the runtime and interaction mode the approver saw
  ([proposalThreads](../../apps/server/src/proposals/proposalThreads.ts)). The same thread rules
  apply as for a message from outside the app.
- The approving session's own mode ceiling applies to the turn.
- A suggestion from a session that is revoked or expired is withdrawn instead of approved
  ([proposalSessions](../../apps/server/src/proposals/proposalSessions.ts)). Liveness is checked
  again after the claim, because the revocation sweep skips `accepting` rows; a revocation after the
  turn start is dispatched cannot be undone.
- The text is held to plain visible text by one shared function
  ([proposalText](../../packages/shared/src/proposalText.ts)) that the server enforces and clients
  call to explain a refusal.
- MCP has no path to submit, approve, or read a suggestion.

A row has one of two sources. A `device` row is the text above. An `assistant` row is raised by the
[assistant inbox wake reactor](../../apps/server/src/assistantInbox/WakeReactor.ts) for a final
reply on a thread it may not wake on its own (not approval-required, a
provider that ignores permission modes, or `autoWake` off). It holds
no text of the assistant's: only the exchange, account and reply number, so the reply is read from
the inbox and never stored here. Rules that differ:

- One open card per exchange (a partial unique index), at most five over its life. The reactor
  withdraws it when the exchange ends or is read, the thread goes away, or the thread becomes one
  it wakes by itself; rejecting it marks that reply settled on the exchange (`woken_n`).
- Every path keyed by a session (`withdraw`, `withdrawForSession`, the dead-session sweep, the
  subscription's liveness filter) is limited to `device`; an assistant row's stand-in submitter
  `assistant:<exchangeId>` would otherwise read as a dead session.
- Approval is not the device path: the exchange stands in for the submitter and must still be
  `replied`, unread and error-free for this thread. The turn is the fixed wake-up text under the
  wake message id prefix, so it counts as started by outside text (no new errands, no messages to
  other threads). Its command id uses `server:assistant:wake-approved-command:`, which the decider
  exempts only from the approval-required mode check; the mode must still equal the thread's, the
  thread must be idle and not a crew member. The whole `server:assistant:wake` namespace is
  reserved: the client command normalizer refuses it. The approving session's ceiling applies.
- Approval holds only for the reply the person saw: the request carries `expectedReplyN` (the card's
  reply number) and is refused (`reply_changed`) unless it equals both the card's and the
  exchange's `last_reply_n`. The woken turn's `assistant_check` is bounded the same way: it may
  read only the exchange its wake message names, never waits, and returns replies and cards up to
  `wake_reply_n`, marking only those read. A later reply leaves the exchange open and raises a new
  card (or an automatic wake-up).
- A session without `orchestration:operate` is never sent an assistant row, in the snapshot or in
  changes, because it names an inbox account and exchange.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects
directly to each environment. It does not proxy traffic or hold server-side
pairing state. Hosting the UI over HTTPS therefore cannot make a plain HTTP LAN
backend accessible from that browser context.

A [hosted pairing URL](../../apps/web/src/hostedPairing.ts) identifies the backend
in its query and carries the pairing secret in its fragment. Fragments stay out
of requests to the hosted origin. The browser exchanges the secret with the
environment and strips it from its history. Moving the token into a query
parameter would disclose it to the wrong origin.

## Bind host and pairing policy are separate

The desktop's `tunnel-only` mode binds the backend to `127.0.0.1` yet still lets
remote devices pair, so the bind host no longer implies the auth policy. Desktop
passes `remotePairing` in the bootstrap, and the server accepts one-time-token
pairing on a loopback bind when it is set ([auth policy](../../apps/server/src/auth/EnvironmentAuthPolicy.ts)).
Only `network-accessible` binds `0.0.0.0` and advertises LAN and tailnet IP
endpoints; a tunnel-only host advertises just the relay and Tailscale Serve HTTPS
endpoints, and none when neither is configured.

Session cookies get `Secure` only for requests this computer's proxy forwards with
`x-forwarded-proto: https`. The relay tunnel discards any `x-forwarded-proto` the
client sent and sets it from the relay URL's scheme, so a client cannot choose it.

## Access and process ownership are different

Tailscale supplies an endpoint for ordinary pairing, so it needs no separate
environment type. Authentication remains the environment's responsibility for
every route. See [environment authentication](./environment-auth.md) and the
[OOP Connect trust boundary](./t3-connect.md).

SSH can launch a server as well as forward a port. Desktop main owns that
lifecycle because it can spawn SSH and handle authentication prompts. The
renderer uses the forwarded endpoint through the shared connection runtime.
[SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the
launcher owns it; a server it discovered already running must survive a client
disconnect. Reconnection restores the forward before opening the application
transport.

Remote servers can outlive several client releases. Clients must use advertised
capabilities and handle their absence, rather than assume their own version
describes the server. Process replacement belongs to the launcher's
[update protocol](./server-updates.md); the connection runtime handles the
resulting disconnect.

### Desktop without a local environment

Desktop normally launches its own primary server, but the desktop setting `localEnvironmentEnabled`
(`apps/desktop/src/settings/DesktopAppSettings.ts`) turns that off. Changing it relaunches the app;
no local state is deleted. On the next start the main process skips port selection, server exposure,
and the primary and WSL backends, and opens the window right away. The renderer sees this through
`desktopBridge.getLocalEnvironmentEnabled()`: `readPrimaryEnvironmentTarget` returns null, so primary
auth and platform-managed discovery are skipped and only saved environments (pairing, relay, SSH)
connect. This is possible because the desktop renderer is not served by the backend: the `t3code://`
scheme serves the bundled client from disk (Vite in development) and API traffic always goes to the
environment's own URL.
