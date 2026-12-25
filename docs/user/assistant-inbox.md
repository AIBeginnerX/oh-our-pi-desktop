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
  errand, only when that thread is in approval-required mode and its provider
  follows OOP's permission modes. ZCode and MiniMax Code do not, so their
  threads are never woken automatically. Otherwise the reply waits in the inbox
  and the thread shows an approval card (see below). It can only be changed in
  this file.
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
  Your panel messages count as part of the errand in progress. Other accounts
  with an errand in progress show their status above the conversation, and you
  can switch to one from there.

In the terminal, use [the Assistant inbox commands](terminal-app.md#assistant-inbox) to
read and send messages, choose a numbered answer, or cancel the exchange.

The status next to an errand tells you where it stands. **Delivery unclear**
means OOP could not confirm the message arrived; check the conversation before
sending it again. **Also sent from the app** means someone wrote in the
service's own app during the errand, so the thread is not woken automatically.

## When a reply arrives

- A thread in approval-required mode whose connector has `autoWake` on is woken
  automatically, unless it runs on ZCode or MiniMax Code: the agent is told a
  reply came and reads it with `assistant_check`.
- Any other thread (another mode, `autoWake` off, or one of those providers)
  shows an **Assistant
  reply** card. Nothing reaches the agent until a session that can operate
  approves the card; the agent then reads the reply and continues with the
  thread's own permissions. The agent reads only the replies that have arrived
  so far; a reply that arrives later needs your approval again, and if one
  arrives while you approve, the approval is refused and the card shows the new
  reply. The card does not show the reply: open **View in inbox** to read it
  first. Rejecting the card leaves the reply in the inbox; a later reply raises a
  new card.
- A card is not raised while the assistant is asking you to choose (answer
  that in the inbox panel), or for progress updates. It disappears if the agent
  reads the reply some other way, the errand ends, or the thread is archived.

Only sessions that can operate see these cards.

## Assistant room

Open **Assistant room** from the current thread's right-panel add menu.
Choose an assistant account to see its conversation alongside messages you
send from the room to coding threads in the same project and their replies.
Use **Assistant inbox** to answer cards.

Click **Forward** on a reply to attach it as a quote. Choose the assistant or
a project thread in **Send to**, write your message, and send it yourself.
Coding threads receive assistant replies as reference material. To send a
coding thread's reply, choose an assistant as the recipient. Remove the quote
to send your message to a coding thread.

Without a quote, you can pick up to three recipients, at most one of them an
assistant, and send the same message to all of them. Turn on **Auto review
once** to have each answer shared with the other recipients for one review
round. Only Codex threads in approval-required mode take part in the review;
other recipients answer once. A discussion stops after five minutes or six
messages, and you can stop it from the room at any time. A recipient that is
busy, asks for approval, or loses its session is left out, and the room shows
why. While a discussion uses an assistant account, the inbox cannot send to
that account.

## Safety

- Assistant replies are untrusted text. A web address in a reply opens in your
  browser, exactly as it appears in the text.
- Agents cannot answer the assistant's cards. Choices, payment, call, and send
  confirmations, one-time codes, and sign-ins are for you, in the panel or the
  service's app.
- A turn that was started by an assistant reply or from the assistant room
  cannot send a new errand, send messages to other threads, or delegate tasks.
- **Forward** refuses a reply that contains text an agent could read as a
  command (a `$skill` or an `@file`), and drops characters you cannot see
  from what it forwards. When the target thread can run without approval, the
  room warns you before you send.
