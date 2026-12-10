# Remote access

Connect a phone, browser, or another desktop app to OOP running on a different
machine. That machine must stay running and reachable while you work.

## OOP Connect

OOP Connect makes an environment available to your other devices without setting
up router forwarding. In the desktop app on the host, open **Settings →
Connections**, sign in, and enable **OOP Connect** for that environment.

For a command-line host, run:

```bash
oop server connect
```

Follow the sign-in instructions, then start the server with `oop server serve`.
To run it as a [background service](./background-service.md), connect to the host
from the desktop app over SSH. Saving your sign-in alone does not make the machine
reachable.

On your other device, sign in to the same OOP Connect account and choose the
environment. Over SSH, the CLI prints a browser link and a short code. Open the
link on any device, confirm the code matches, and approve. The CLI continues on
its own, so you do not need to forward an OAuth callback port.

OOP Connect renews access credentials when needed without disconnecting a healthy
connection. Pull request diffs and provider settings keep working after the
previous credential expires. A failed renewal affects that request; it does not
disconnect an otherwise healthy conversation.

## Pair over a LAN or private network

Use direct pairing when the other device can reach the host's network address.

A desktop host has three network modes in **Settings → Connections**. Changing
the mode restarts the desktop app.

- **Local only** (default): only this computer can connect.
- **Remote access** (**Network access** switch, recommended): OOP still listens
  only on this computer, and other devices connect through an OOP Connect relay
  or Tailscale HTTPS (Tailscale Serve). Both encrypt the connection. You can pair
  devices in this mode, but each needs one of those routes to be set up.
- **Direct access on the same network (LAN)**: a second switch, shown once remote
  access is on. OOP also listens on every network interface of this computer over
  unencrypted HTTP, so anyone on the network can reach the sign-in page and read
  pairing links and sessions in transit. Turn it on only on a network you trust,
  after the warning.

Existing settings do not change when you update: a host that already had
**Network access** on keeps both switches on. Turning remote access off always
returns to local only.

For direct access, create a pairing link using an address the other device can
reach.

To use the desktop from a phone, click the phone icon next to Settings in the
sidebar. If the computer is local only, it switches to remote access (never to
direct LAN access) and shows a one-time QR code once a relay or Tailscale HTTPS
address exists; otherwise it points you to the settings to set one up. Scan it with the phone camera. The code opens the relay mobile web
in your phone browser, the only supported way to work from a phone, with the full
web features. The native OOP app is no longer supported.

Pick **Mobile web** in the dialog before scanning; it remembers the choice.

To use it away from your Wi-Fi without router setup, deploy your own Cloudflare
relay once (see `infra/oop-relay/README.md`), then enter its address under
**Use away from home** in the same dialog. The desktop dials out to the relay,
so phones reach it from any network while the desktop is online. Pick
**Cloudflare relay** before scanning the code. Cloudflare terminates TLS for
the relay, so traffic is visible to your Cloudflare account; paired devices
still have to sign in to the desktop.

For a command-line host, replace `<private-ip>` with the host's LAN or tailnet
address:

```bash
oop server serve --host <private-ip>
```

If a server is already running, generate a fresh link without restarting it:

```bash
oop server pair
```

The link is limited by default (see below). Add `--full-access` for your own device that needs the
same authority as this computer; `oop server auth pairing create` takes the same flag.

Scan the QR code on your phone or paste the pairing URL into **Add environment**
in the receiving app. Connection settings are under **Settings → Connections**,
including on a phone. A loopback address such as `127.0.0.1` reaches only the
device opening the link.

Pairing authorizes that device for future connections. Use a fresh one-time link
for each new device; you do not need the original token to reconnect. Links
created in Settings can only be copied from the client that created them while
its Connections page stays open. If you leave or reload that page, create
another link to share.

### What a paired device can do

A paired device has one of four access levels. You choose it when you create its pairing link in
**Settings → Connections**.

| Level                     | What the device can do                                                                                                                                                                                | If it is lost or stolen                                                                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Full access**           | Everything you can do at this computer, including terminals and threads in **Full access** mode. Turn on **Allow full access on this device** when you create the link.                               | Someone holding it can run anything on this computer. Revoke it at once.                                                                                                                   |
| **Limited** (the default) | Run threads in **Auto** mode or below, run the project scripts and checks already set up, and answer an agent's requests. It cannot open terminals or create or move threads in **Full access** mode. | The limit is not a barrier: a limited device can still edit files in a project and approve what an agent asks for, so someone holding it can still get commands to run. Revoke it at once. |
| **View and suggest**      | Read threads, diffs, and status, and suggest messages for existing threads. A suggestion runs only after you approve it at this computer.                                                             | It cannot make this computer run anything. It can still read what it could read before, so revoke it.                                                                                      |
| **View only**             | Read threads, diffs, and status. It cannot send messages, answer an agent's requests, or start a thread.                                                                                              | It cannot make this computer run anything. It can still read what it could read before, so revoke it.                                                                                      |

A limited device is limited in what it can do through OOP, not isolated from the host. The QR code in
**Connect mobile** always pairs a limited phone; create a link in Settings for a phone that needs
more or less.

A device that cannot run threads (**View and suggest** and **View only**) reads only files git does
not ignore, and never the `.git` folder or files that usually hold credentials, such as `.env` or
private keys. It needs a git repository to read from: a project that is not one, or one whose
folder is your home folder, shows it no files. It cannot reach other environments through this
computer, look up repositories, open the assistant inbox or assistant room, or see device screens
and their state. It sees pull requests only from a project's own repository, not from any other
repository on the same host. Settings sent to it leave out folder paths on this computer and the
names of signed-in accounts. A pull request of a project's own repository shows its committed
content as it is, and a turn's list of changed files still names files the diff leaves out.

#### Suggest messages from a device

To pair a device that suggests, choose **View and suggest** in **Create pairing link** and enter a
name for the device; the name is required, and **Allow full access on this device** does not apply.
From a command line, run:

```bash
oop server pair --view-and-suggest --label "Kitchen iPad"
```

On the device, open an existing thread and write in the box at the bottom. **Send suggestion**
sends the text to this computer; nothing is sent to the agent yet. The device sees its own
suggestions as waiting, approved, or rejected, and can withdraw a waiting one. A device cannot
start a thread.

At this computer, a card appears at the top of that thread, apart from the agent's own approval
requests, and the thread shows **Suggestion** in the
sidebar. If notifications are on, you are told which device sent one; the notification never
includes the text. The card shows the device's name, the date it was paired, when the suggestion
was sent, and the whole text as plain text. Then choose:

- **Approve suggestion** to start a turn with exactly that text, in the thread's current mode.
  The card shows the mode. The thread must be idle, with no turn running and no approval or
  question waiting for you; otherwise approval is refused and you can try again later. If the
  thread's mode changed since the card appeared, approval is refused and you read it again.
- **Reject** to discard it.
- **Edit and send** to copy the text into this thread's message box and reject the suggestion,
  so you can change it and send it yourself.

Approve each suggestion separately; there is no approve-all. Read the text before you approve: the
agent treats it as if you had typed it. A card warns when a word mixes letters of different
alphabets, such as a Latin and a Cyrillic letter, which can make a word look like another one.

A device can have 5 suggestions waiting and make 20 in an hour. A suggestion holds up to 4,000
characters of plain text. These are refused: invisible characters, some emoji (those that use a
variation selector), special spaces, long runs of blank lines or spaces, text that starts with a
currency symbol such as `$`, text that contains a skill mention such as `$name`, and any line that
starts with `/` or `!`. If you revoke a device, its waiting suggestions are withdrawn.

The terminal UI (`oop`) does not show or approve suggestions. Use the desktop or web app.

#### What this does not protect

Approving a suggestion hands its text to the agent, and OOP does not limit what the agent does with
it, so approve only what you would be willing to type yourself. A device that can read can read your
project's source and your threads for as long as it stays paired.

A device keeps the level it was paired with: one paired before limited access existed keeps full
access. To change a device, open **Settings → Connections**, revoke its session, and pair it again.

### Balance new threads across machines

Auto balance is off by default. On web and desktop, enable it in
**Settings → Connections → Load balancing** to automatically choose a machine for
new threads in projects grouped across connected environments. The section
appears once two or more machines are switched on.
Each machine starts at **Normal**. Choose **Prefer** to favor it when it has CPU and
memory available, **Less often** to reduce its share, or **Manual only** to exclude
it from automatic selection. These are preferences, not fixed traffic percentages.
Preferences are saved separately in each client.

The composer checks eligible machines when choosing a draft's environment, then keeps
that choice stable. Choose **Auto balance** again to check current resources, or choose
a specific machine to override it. Choosing a branch or worktree also keeps the draft
on that machine. Existing threads stay where they started. If resource checks are
unavailable or all eligible machines are full, choose a machine manually to continue.
Mobile keeps its manual environment selection.

### Tailscale HTTPS

Join both devices to the same tailnet. In the desktop app, enable **Tailscale
HTTPS** in **Settings → Connections**. Turn it off there to remove that route.

To start a command-line server with Tailscale HTTPS:

```bash
oop server serve --tailscale-serve
```

For an already-running server:

```bash
oop server pair --tailscale
```

The pairing link uses an address such as `https://machine.tailnet.ts.net/`.
The mapping created by `pair --tailscale` persists across restarts and follows
the server when it restarts on a new port, as the background service does.
Remove its default-port mapping with:

```bash
tailscale serve --https=443 off
```

If that port is already in use, choose another with
`--tailscale-serve-port`. See `oop server pair --help` for other pairing options.

### Behind a reverse proxy

If your proxy rewrites the `Host` header, make it forward the original in
`X-Forwarded-Host` so browser sessions can open WebSocket connections. Modern
browsers also work without it when the page and the server share an origin.

### Pairing links

A pairing link opens your own server directly, so the device that opens it must
be able to reach that address. On mobile, an IP address entered without a scheme
uses HTTP, so include `https://` when your server uses HTTPS.

## Desktop-managed SSH

In the desktop app, open **Settings → Connections → Add environment**, choose
**SSH**, and enter a host or SSH alias such as `user@example.com`. A Tailscale
name or address (`user@machine.tailnet.ts.net`, `user@100.x.y.z`) works the
same way. OOP starts or reuses a server there and opens the port forward for
you. Projects, provider credentials, and agent work stay on the remote machine.

The first time you connect to a host, OOP shows its key fingerprint and asks
whether to trust it; compare it with the host's own before you accept. A key
that later changes is refused.

The remote host must be Linux (x64 or arm64) or an Apple Silicon Mac with `tar`, `sha256sum` or
`shasum`, and [provider setup](./install.md#providers). The first launch copies
the server from your computer to `~/.oop-desktop/runtime` on the host, over the
same SSH connection, so it takes longer than later ones; it needs nothing from
the internet. The server keeps its data in `~/.oop-desktop`, apart from any other
OOP install on that host.
Provider CLIs must be on the `PATH` of a non-interactive login shell there;
check with:

```bash
ssh user@example.com 'sh -lc "command -v claude codex"'
```

The remote server has its own provider settings and sign-ins. To turn a provider
on there, open **Settings → Providers**, pick the remote environment at the top,
and enable it; its CLI must be installed and signed in on the remote host.

The desktop app installs or reuses OOP's background service for `~/.oop-desktop`
on the host. When the service is older than the
app, the app switches it to the app's version and restarts it; it never moves
the service to an older version. A server you started by hand is left alone.

If SSH reconnecting fails after an app update, retry the launch once. Removing
the connection stops a server that OOP launched; a server that was already
running is left alone.

For Antigravity's Google callback on a remote host, see
[remote sign-in](./providers-antigravity.md#sign-in-from-a-remote-device).

## Manage or revoke access

On the host, **Settings → Connections** lets authorized administrators create
pairing links and revoke client sessions. Revoking an unused link prevents new
pairings; revoke a device's session to remove its existing access. Command-line
management is available through `oop server auth --help`.

A session with an open connection stays listed after its access credential
expires.

To remove an environment from OOP Connect, open your account menu's **OOP Connect**
page and choose **Deregister**. This
revokes its cloud access and frees its host space even when the environment is
offline or has been wiped. Removing an environment from a device's connection
settings only forgets it on that device; it stays registered to your account.

When idle tunnel cleanup is enabled, OOP Connect removes a linked environment's
tunnel after it stays offline for several minutes. The environment stays linked
and keeps the same address. When the host starts again or wakes, OOP Connect
creates a replacement tunnel on its own. You do not need to pair again. Cleanup
usually runs five to ten minutes after the tunnel goes down.

On a command-line host, `oop server connect unlink` disables exposure while retaining
your login; `oop server connect logout` also clears that login. Background-service
[removal](./background-service.md#manage-the-service) is separate.

Treat pairing URLs and authorization codes as passwords. Do not include them in
screenshots, logs, or bug reports.

## OOP Connect troubleshooting

Run `oop server connect status` on the host to inspect saved authorization and link
configuration. It is not a live reachability check. If the environment appears
offline, run `oop server service status` and read the displayed log. If it disappears
when SSH closes, see [background-service troubleshooting](./background-service.md#troubleshooting).

| Error                                                     | Recovery                                                                                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `environment_link_limit_exceeded` or managed tunnel limit | Deregister an unused environment, then restart OOP on the host.                                                                                                     |
| `auth_invalid` or `invalid_bearer`                        | Run `oop server connect login`. If credentials were revoked, run `oop server connect logout`, then `oop server connect` again. Restart the server after signing in. |
| Expired or invalid link proof                             | Check the host's date and time, update OOP, then restart it.                                                                                                        |
| HTTP 403 without a recognized error                       | Check relay access, proxies, and firewall rules. Keep any Cloudflare Ray ID for a bug report.                                                                       |
| HTTP 408, 429, or 5xx                                     | Check network and relay availability. Startup retries temporary failures for up to ten minutes.                                                                     |

After fixing a permanent rejection, restart the host's server. On Linux, use
`systemctl --user restart t3code.service` for the background service. For a
foreground server, stop it and run `oop server serve` again with your usual options.
Include the diagnostic message and trace ID when reporting a persistent failure.

For a connection that still fails after linking, check the date and time on both
devices. For server version warnings, follow [Updating OOP](./updating.md).

## Using the Desktop App as a Remote Only

If a computer should only drive work running elsewhere, turn off its local environment. In the
desktop app, open **Settings → Connections** and switch off **Local
environment**. OOP restarts without a local server: no local agents or terminals run, WSL
backends stay off, and other devices can no longer connect to this computer. Your projects,
history, and saved connections are kept, and you keep working through pairing, OOP Connect, or SSH.

Switch **Local environment** back on in the same place to restart with your previous local
settings.
