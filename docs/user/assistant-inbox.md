# Assistant inbox

The assistant inbox connects a personal AI assistant service to OOP, the kind
that books, orders, calls, or researches on your behalf. Agents can hand it an
errand, and the thread that asked picks the work up again when the assistant
replies. You can read and answer the same conversation yourself in the right
panel.

OOP does not ship a connector for any service. You install one on the
environment's host, and OOP runs it.

## Turn it on

Create `~/.oop-assistants/connectors.json` on the host that runs the
environment:

```json
{
  "connectors": {
    "my-assistant": {
      "label": "My assistant",
      "command": ["/absolute/path/to/node", "/absolute/path/to/connector.mjs", "rpc"],
      "autoWake": true
    }
  }
}
```

- The file must belong to the user that runs OOP and must not be writable by
  others (`chmod 600`). Otherwise OOP ignores it.
- `command` uses absolute paths. OOP runs it with a minimal environment and
  stops it after 25 seconds.
- `autoWake` lets a reply start a new turn in the thread that delegated the
  errand. It can only be changed in this file.
- Restart OOP after editing the file. Without the file the feature stays off
  and nothing is shown.

A connector reads one JSON request on stdin and writes one JSON line to stdout.
The request types are listed in
[`Connector.ts`](../../apps/server/src/assistantInbox/Connector.ts).

## Sign in

Account management requires a full-access session, such as the desktop app on
the environment’s host.

Open **Settings → Integrations** and find the assistant inbox section. Add an
account, then sign in by phone or with a browser. For browser sign-in, OOP
opens the service's page in a new tab; paste the address you land on back into
OOP. Codes and addresses you paste are passed to the connector only.

## Use it

- **From an agent:** ask the agent to hand the errand to your assistant. It
  uses the `assistant_send` and `assistant_check` tools. One errand per account
  is in progress at a time.
- **In the panel:** open **Assistant inbox** from the right panel's add menu to
  read the conversation, answer the assistant's questions, and send follow-ups.
  Your panel messages count as part of the errand in progress.

In the terminal, use [the Assistant inbox commands](terminal-app.md#assistant-inbox) to
read and send messages, choose a numbered answer, or cancel the exchange.

The status next to an errand tells you where it stands. **Delivery unclear**
means OOP could not confirm the message arrived; check the conversation before
sending it again. **Also sent from the app** means someone wrote in the
service's own app during the errand, so the thread is not woken automatically.

## Safety

- Replies are treated as untrusted text. Agents see them only as tool results.
- Agents can answer only simple choice questions. Payment, call, and send
  confirmations, one-time codes, and sign-ins are for you, in the panel or the
  service's app.
- A turn that was started by an assistant reply cannot send a new errand.
