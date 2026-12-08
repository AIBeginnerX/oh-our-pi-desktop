//! Account-scoped Assistant inbox state for the visible right-hand panel.

use crate::app::{App, Msg, Side};
use crate::i18n::tr;
use crate::panels_common::{Ctx, View, finish, head, margin, window_scrolled, wrapped};
use crate::wire::{PendingCall, StreamMsg};
use ratatui::text::Line;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};
use tokio::task::JoinHandle;

#[derive(Deserialize)]
pub(crate) struct Status {
    pub enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    pub account_key: String,
    pub label: String,
    pub is_default: bool,
    pub logged_in: bool,
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Exchange {
    pub exchange_id: String,
    pub status: String,
}

#[derive(Deserialize)]
pub(crate) struct Entry {
    pub n: u64,
    pub kind: String,
    pub text: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct Card {
    pub n: u64,
    pub kind: String,
    pub text: Option<String>,
    pub options: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Update {
    #[serde(rename = "type")]
    kind: UpdateKind,
    entries: Vec<Entry>,
    pub cards: Vec<Card>,
    pub exchange: Option<Exchange>,
    pub error: Option<String>,
    next_after: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum UpdateKind {
    Snapshot,
    Delta,
}

pub(crate) struct Inbox {
    pub entries: BTreeMap<u64, Entry>,
    pub latest: Update,
}

impl Inbox {
    pub(crate) fn apply(current: &mut Option<Self>, mut update: Update) {
        match update.kind {
            UpdateKind::Snapshot => {
                let entries = update
                    .entries
                    .drain(..)
                    .map(|entry| (entry.n, entry))
                    .collect();
                *current = Some(Self {
                    entries,
                    latest: update,
                });
            }
            UpdateKind::Delta => {
                if let Some(inbox) = current
                    && update.next_after >= inbox.latest.next_after
                {
                    inbox
                        .entries
                        .extend(update.entries.drain(..).map(|entry| (entry.n, entry)));
                    inbox.latest = update;
                }
            }
        }
    }
}

#[derive(Default)]
pub(crate) struct State {
    epoch: u64,
    task: Option<JoinHandle<()>>,
    subscription: Option<PendingCall>,
    retry_after: Option<Instant>,
    retry_wake: Option<JoinHandle<()>>,
    pub selected: Option<String>,
    pub accounts: Vec<Account>,
    accounts_loaded: bool,
    pub inbox: Option<Inbox>,
    pub error: Option<&'static str>,
}

impl State {
    pub(crate) fn stop(&mut self) {
        self.subscription = None;
        self.retry_after = None;
        if let Some(wake) = self.retry_wake.take() {
            wake.abort();
        }
        if let Some(task) = self.task.take() {
            task.abort();
            self.epoch += 1;
        }
        self.accounts.clear();
        self.accounts_loaded = false;
        self.inbox = None;
        self.error = None;
    }
}

impl Drop for State {
    fn drop(&mut self) {
        self.stop();
    }
}

fn shown(app: &App) -> bool {
    app.assistant_enabled
        && app.side_view == Side::Assistant
        && app.screen.is_none()
        && app.side_shown()
}

pub(crate) fn stop_when_hidden(app: &mut App) {
    if !shown(app) {
        app.assistant.stop();
    }
}

/// The layout is authoritative about visibility, including when the list takes the panel's slot.
pub(crate) fn sync(app: &mut App) {
    sync_at(app, Instant::now());
}

fn sync_at(app: &mut App, now: Instant) {
    if !shown(app) {
        app.assistant.stop();
        return;
    }
    if app.assistant.task.is_some() || app.assistant.retry_after.is_some_and(|after| now < after) {
        return;
    }
    let Some(rpc) = app.rpc.clone() else { return };
    if let Some(wake) = app.assistant.retry_wake.take() {
        wake.abort();
    }
    let epoch = app.assistant.epoch;
    let tx = app.sender();
    app.assistant.task = Some(tokio::spawn(async move {
        let result = rpc
            .call("assistantInbox.accounts.list", json!({}))
            .await
            .ok()
            .and_then(|value| serde_json::from_value::<Vec<Account>>(value).ok());
        let _ = tx.send(Msg::Ext(Box::new(move |app| {
            if app.assistant.epoch != epoch {
                return;
            }
            let Some(accounts) = result else {
                app.assistant.task = None;
                let after = Instant::now() + Duration::from_secs(5);
                app.assistant.retry_after = Some(after);
                // sync runs on redraw, so wake an otherwise idle panel at the deadline.
                let tx = app.sender();
                app.assistant.retry_wake = Some(tokio::spawn(async move {
                    tokio::time::sleep_until(tokio::time::Instant::from_std(after)).await;
                    let _ = tx.send(Msg::Ext(Box::new(|_| {})));
                }));
                app.assistant.error = Some("assistant.accountsFailed");
                return;
            };
            app.assistant.retry_after = None;
            app.assistant.error = None;
            let preferred = app.assistant.selected.as_deref();
            app.assistant.selected = accounts
                .iter()
                .find(|account| Some(account.account_key.as_str()) == preferred)
                .or_else(|| accounts.iter().find(|account| account.is_default))
                .or_else(|| accounts.first())
                .map(|account| account.account_key.clone());
            app.assistant.accounts = accounts;
            app.assistant.accounts_loaded = true;
            subscribe(app);
        })));
    }));
}

fn subscribe(app: &mut App) {
    let (Some(rpc), Some(account)) = (&app.rpc, &app.assistant.selected) else {
        return;
    };
    // Interrupt the old request before the new one goes to the socket writer.
    app.assistant.subscription = None;
    if let Some(previous) = app.assistant.task.take() {
        previous.abort();
    }
    let (subscription, mut rx) = rpc
        .stream("assistantInbox.subscribe", json!({"accountKey": account}))
        .into_parts();
    app.assistant.subscription = Some(subscription);
    app.assistant.epoch += 1;
    app.assistant.inbox = None;
    app.assistant.error = None;
    app.panel_scroll.set(0);
    let epoch = app.assistant.epoch;
    let tx = app.sender();
    let task = tokio::spawn(async move {
        crate::app::forward_messages(&mut rx, tx, move |message| {
            Msg::Ext(Box::new(move |app| {
                if app.assistant.epoch != epoch {
                    return;
                }
                match message {
                    StreamMsg::Item(value) => match serde_json::from_value(value) {
                        Ok(update) => Inbox::apply(&mut app.assistant.inbox, update),
                        Err(_) => {
                            app.assistant.subscription = None;
                            app.assistant.inbox = None;
                            app.assistant.error = Some("assistant.streamFailed");
                        }
                    },
                    StreamMsg::End(_) => app.assistant.error = Some("assistant.streamFailed"),
                }
            }))
        })
        .await;
    });
    app.assistant.task = Some(task);
}

#[derive(Debug, PartialEq, Eq)]
enum Command<'a> {
    Toggle(&'static str),
    Send(&'a str),
    Answer(u64, u64),
    Account(&'a str),
    Cancel,
}

fn parse(argument: &str) -> Option<Command<'_>> {
    let (verb, tail) = argument
        .trim()
        .split_once(char::is_whitespace)
        .unwrap_or((argument.trim(), ""));
    let tail = tail.trim();
    Some(match (verb, tail) {
        ("", "") => Command::Toggle(""),
        ("on", "") => Command::Toggle("on"),
        ("off", "") => Command::Toggle("off"),
        ("send", text) if !text.is_empty() => Command::Send(text),
        ("account", label) if !label.is_empty() => Command::Account(label),
        ("answer", numbers) => {
            let mut words = numbers.split_whitespace();
            let number = |word: &str| {
                word.bytes()
                    .all(|byte| byte.is_ascii_digit())
                    .then(|| word.parse::<u64>().ok())
                    .flatten()
                    .filter(|n| (1..=9_007_199_254_740_991).contains(n))
            };
            let card = number(words.next()?)?;
            let choice = number(words.next()?)?;
            if words.next().is_some() {
                return None;
            }
            Command::Answer(card, choice)
        }
        ("cancel", "") => Command::Cancel,
        _ => return None,
    })
}

fn choice_payload(
    account: &str,
    inbox: Option<&Inbox>,
    card_n: u64,
    choice: u64,
) -> Result<Value, &'static str> {
    let card = inbox
        .and_then(|inbox| inbox.latest.cards.iter().find(|card| card.n == card_n))
        .ok_or("assistant.closedCard")?;
    if card.kind != "choice" {
        return Err("assistant.answerElsewhere");
    }
    if choice == 0 || choice > card.options.len() as u64 {
        return Err("assistant.invalidChoice");
    }
    Ok(json!({"accountKey": account, "cardN": card_n, "choice": choice}))
}

#[derive(Deserialize)]
pub(crate) struct SendResult {
    pub result: Delivery,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Delivery {
    Accepted,
    Rejected,
    Unknown,
}

pub(crate) fn command(app: &mut App, argument: &str) -> Option<&'static str> {
    match parse(argument) {
        Some(Command::Toggle(action)) => Some(action),
        Some(command) => {
            if let Err(key) = operate(app, command) {
                app.notice = Some(tr(key).into());
            }
            None
        }
        None => {
            app.notice = Some(tr("assistant.usage").into());
            None
        }
    }
}

fn operate(app: &mut App, command: Command<'_>) -> Result<(), &'static str> {
    if !shown(app) {
        return Err("assistant.openFirst");
    }
    if !app.assistant.accounts_loaded {
        return Err(app.assistant.error.unwrap_or("assistant.loading"));
    }
    if let Command::Account(label) = command {
        let accounts = &app.assistant.accounts;
        let account = accounts
            .iter()
            .find(|account| account.account_key == label)
            .or_else(|| {
                let mut matches = accounts.iter().filter(|account| account.label == label);
                matches.next().filter(|_| matches.next().is_none())
            })
            .ok_or("assistant.unknownAccount")?;
        if app.assistant.selected.as_deref() != Some(&account.account_key)
            || app.assistant.error.is_some()
        {
            app.assistant.selected = Some(account.account_key.clone());
            subscribe(app);
        }
        return Ok(());
    }
    let account = app
        .assistant
        .selected
        .as_deref()
        .ok_or("assistant.noAccounts")?;
    let inbox = app.assistant.inbox.as_ref();
    let (method, payload) = match command {
        Command::Send(text) => (
            "assistantInbox.send",
            json!({"accountKey": account, "text": text}),
        ),
        Command::Answer(card, choice) => (
            "assistantInbox.answer",
            choice_payload(account, inbox, card, choice)?,
        ),
        Command::Cancel => {
            let exchange = inbox
                .and_then(|inbox| inbox.latest.exchange.as_ref())
                .filter(|exchange| {
                    matches!(
                        exchange.status.as_str(),
                        "sending"
                            | "waiting"
                            | "send_unknown"
                            | "needs_input"
                            | "replied"
                            | "mixed"
                    )
                })
                .ok_or("assistant.noExchange")?;
            (
                "assistantInbox.cancel",
                json!({"exchangeId": exchange.exchange_id}),
            )
        }
        Command::Toggle(_) | Command::Account(_) => unreachable!(),
    };
    let rpc = app.rpc.as_ref().ok_or("notice.offline")?;
    let reply = rpc
        .start_call(method, payload)
        .map_err(|_| "notice.offline")?;
    let epoch = app.assistant.epoch;
    let tx = app.sender();
    tokio::spawn(async move {
        let result = reply.await.ok();
        let key = if method == "assistantInbox.cancel" {
            if result
                .and_then(|value| serde_json::from_value::<Exchange>(value).ok())
                .is_some()
            {
                "assistant.cancelled"
            } else {
                "assistant.cancelFailed"
            }
        } else {
            match result.and_then(|value| serde_json::from_value::<SendResult>(value).ok()) {
                Some(SendResult {
                    result: Delivery::Accepted,
                }) => "assistant.accepted",
                Some(SendResult {
                    result: Delivery::Unknown,
                }) => "assistant.exchange.send_unknown",
                _ => "assistant.sendFailed",
            }
        };
        let _ = tx.send(Msg::Ext(Box::new(move |app| {
            if app.assistant.epoch == epoch {
                app.notice = Some(tr(key).into());
            }
        })));
    });
    Ok(())
}

fn plain_text(text: &str) -> String {
    text.chars()
        .filter_map(|ch| match ch {
            '\n' | '\t' => Some(' '),
            ch if ch.is_control() => None,
            ch => Some(ch),
        })
        .collect()
}

pub(crate) fn lines(app: &App, width: usize, height: usize) -> Vec<Line<'static>> {
    let ctx = Ctx::new(&app.theme, &app.sym, 0, false);
    let room = width.saturating_sub(2).max(1);
    let mut rows = head(&ctx, View::Assistant, room, app.assistant_enabled);
    let state = &app.assistant;
    let selected = state
        .accounts
        .iter()
        .find(|account| state.selected.as_deref() == Some(account.account_key.as_str()));
    let mut header =
        |text: &str, style| rows.extend(wrapped(text, style, room).into_iter().map(margin));
    if let Some(account) = selected {
        header(
            &format!(
                "{} · {}",
                tr("assistant.account"),
                plain_text(&account.label)
            ),
            ctx.accent(),
        );
        if !account.logged_in {
            header(tr("assistant.signIn"), ctx.warning());
        }
    } else if state.accounts_loaded {
        header(tr("assistant.noAccounts"), ctx.dim());
    }
    if let Some(error) = state.error {
        header(tr(error), ctx.warning());
    }
    let inbox = state.inbox.as_ref();
    if let Some(error) = inbox
        .and_then(|inbox| inbox.latest.error.as_deref())
        .or_else(|| selected.and_then(|account| account.error.as_deref()))
    {
        header(&plain_text(error), ctx.warning());
    }
    if let Some(exchange) = inbox.and_then(|inbox| inbox.latest.exchange.as_ref()) {
        header(
            tr(&format!("assistant.exchange.{}", exchange.status)),
            ctx.accent(),
        );
    }

    let mut body = Vec::new();
    let mut row = |text: &str, style| body.extend(wrapped(text, style, room));
    if state.accounts.len() > 1 {
        let labels = state
            .accounts
            .iter()
            .map(|account| {
                let duplicate = state
                    .accounts
                    .iter()
                    .filter(|other| other.label == account.label)
                    .count()
                    > 1;
                plain_text(if duplicate {
                    &account.account_key
                } else {
                    &account.label
                })
            })
            .collect::<Vec<_>>()
            .join(" · ");
        row(
            &format!("{} · {labels}", tr("assistant.accounts")),
            ctx.dim(),
        );
    }
    if let Some(inbox) = inbox {
        for entry in inbox.entries.values() {
            let Some(text) = &entry.text else { continue };
            let text = plain_text(text);
            // Cards render below; results and phases only drive the status line.
            match entry.kind.as_str() {
                "progress" => row(&text, ctx.dim()),
                "sent" => row(&format!("{} · {text}", tr("assistant.me")), ctx.text()),
                "reply" => row(&format!("{} · {text}", tr("assistant.reply")), ctx.text()),
                _ => {}
            }
        }
        if inbox.entries.is_empty() && inbox.latest.cards.is_empty() {
            row(tr("assistant.empty"), ctx.dim());
        }
        for card in &inbox.latest.cards {
            let text = plain_text(card.text.as_deref().unwrap_or_default());
            row(&format!("#{} {text}", card.n), ctx.accent());
            if card.kind == "choice" && !card.options.is_empty() {
                for (index, option) in card.options.iter().enumerate() {
                    row(
                        &format!("{}. {}", index + 1, plain_text(option)),
                        ctx.text(),
                    );
                }
            } else {
                row(tr("assistant.answerElsewhere"), ctx.warning());
            }
        }
    } else if state.error.is_none() && (!state.accounts_loaded || selected.is_some()) {
        row(tr("assistant.loading"), ctx.dim());
    }

    let focus = body.len().saturating_sub(1);
    let available = height.saturating_sub(rows.len());
    rows.extend(
        window_scrolled(&ctx, body, focus, available, Some(&app.panel_scroll))
            .into_iter()
            .map(margin),
    );
    finish(&ctx, rows, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    #[test]
    fn command_arguments_only_allow_numbered_answers() {
        assert_eq!(parse(""), Some(Command::Toggle("")));
        assert_eq!(parse("on"), Some(Command::Toggle("on")));
        assert_eq!(parse("off"), Some(Command::Toggle("off")));
        assert_eq!(parse("send  a message"), Some(Command::Send("a message")));
        assert_eq!(parse("account A label"), Some(Command::Account("A label")));
        assert_eq!(parse("cancel"), Some(Command::Cancel));
        assert_eq!(parse("answer 6 2"), Some(Command::Answer(6, 2)));
        for invalid in [
            "answer 6 words",
            "answer 6 2 extra",
            "answer 6 0",
            "answer 0 2",
            "cancel extra",
            "send",
            "account",
            "login",
            "logout",
            "add",
        ] {
            assert_eq!(parse(invalid), None, "{invalid}");
        }

        let mut inbox = None;
        Inbox::apply(
            &mut inbox,
            serde_json::from_value(json!({
                "type": "snapshot", "nextAfter": 4, "entries": [], "exchange": null, "cards": [
                    {"n": 1, "kind": "choice", "options": ["A", "B"]},
                    {"n": 2, "kind": "text", "options": []},
                    {"n": 3, "kind": "otp", "options": []},
                    {"n": 4, "kind": "login", "options": []}
                ]
            }))
            .unwrap(),
        );
        let inbox = inbox.as_ref();
        assert_eq!(
            choice_payload("a", inbox, 1, 2).unwrap(),
            json!({"accountKey":"a","cardN":1,"choice":2})
        );
        for card in [2, 3, 4] {
            assert_eq!(
                choice_payload("a", inbox, card, 1),
                Err("assistant.answerElsewhere")
            );
        }
        assert_eq!(
            choice_payload("a", inbox, 5, 1),
            Err("assistant.closedCard")
        );
        assert_eq!(
            choice_payload("a", inbox, 1, 3),
            Err("assistant.invalidChoice")
        );
    }

    #[test]
    fn assistant_commands_never_enter_input_history() {
        let mut input = crate::input::Input::default();
        input.set("previous");
        input.take(true);
        input.set("/ASSISTANT answer 2 invalid");
        input.take(true);
        assert!(input.history_back());
        assert_eq!(input.text(), "previous");
    }

    #[test]
    fn terminal_text_strips_control_characters() {
        let text = plain_text("한글\x1b[1m\x07\r\x7f\u{009b}\u{009d}\nnext\trow");
        assert_eq!(text, "한글[1m next row");
        assert!(!text.chars().any(char::is_control));
    }

    #[test]
    fn snapshot_and_deltas_merge_by_number_and_replace_metadata() {
        let mut inbox = None;
        let batch = |kind, cursor, entries, cards, error| {
            serde_json::from_value(json!({
                "type": kind, "nextAfter": cursor, "entries": entries, "cards": cards,
                "exchange": null, "error": error
            }))
            .unwrap()
        };
        let entry = |n, text| json!({"n": n, "kind": "reply", "text": text});
        let cards = json!([{"n": 2, "kind": "choice", "options": ["A"]}]);
        Inbox::apply(
            &mut inbox,
            batch(
                "delta",
                2,
                json!([entry(2, "early")]),
                json!([]),
                None::<&str>,
            ),
        );
        assert!(inbox.is_none());
        Inbox::apply(
            &mut inbox,
            batch(
                "snapshot",
                3,
                json!([entry(3, "third"), entry(1, "first")]),
                cards.clone(),
                Some("old"),
            ),
        );
        Inbox::apply(
            &mut inbox,
            batch("delta", 2, json!([entry(2, "stale")]), json!([]), None),
        );
        assert_eq!(inbox.as_ref().unwrap().latest.cards.len(), 1);
        Inbox::apply(
            &mut inbox,
            batch(
                "delta",
                3,
                json!([entry(3, "updated"), entry(2, "second")]),
                json!([]),
                None,
            ),
        );
        let merged = inbox.as_ref().unwrap();
        assert_eq!(
            merged.entries.keys().copied().collect::<Vec<_>>(),
            [1, 2, 3]
        );
        assert_eq!(merged.entries[&3].text.as_deref(), Some("updated"));
        assert!(merged.latest.cards.is_empty());
        assert!(merged.latest.error.is_none());
        Inbox::apply(
            &mut inbox,
            batch(
                "snapshot",
                1,
                json!([entry(1, "new snapshot")]),
                json!([]),
                None,
            ),
        );
        assert_eq!(inbox.unwrap().entries.len(), 1);
    }

    #[test]
    fn card_questions_render_once_and_statuses_stay_out_of_the_conversation() {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let mut app = App::new("test", "/workspace", "/home", tx);
        app.assistant_enabled = true;
        let update = json!({
            "type": "snapshot", "nextAfter": 5, "exchange": null,
            "entries": [
                {"n": 1, "kind": "sent", "text": "find a cafe"},
                {"n": 2, "kind": "send_result", "text": "accepted"},
                {"n": 3, "kind": "reply", "text": "found two"},
                {"n": 4, "kind": "card", "text": "Pick an option"},
                {"n": 5, "kind": "phase", "text": "quiet"}
            ],
            "cards": [{"n": 4, "kind": "choice", "text": "Pick an option", "options": ["A", "B"]}]
        });
        Inbox::apply(
            &mut app.assistant.inbox,
            serde_json::from_value(update).unwrap(),
        );
        let text = lines(&app, 60, 40)
            .iter()
            .map(|line| {
                line.spans
                    .iter()
                    .map(|span| span.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(text.matches("Pick an option").count(), 1, "{text}");
        assert!(text.contains("Me · find a cafe"), "{text}");
        assert!(text.contains("Assistant · found two"), "{text}");
        assert!(
            !text.contains("accepted") && !text.contains("quiet"),
            "{text}"
        );
    }

    #[tokio::test]
    async fn assistant_accounts_failure_retries_after_delay() {
        let (rpc, mut peer) = crate::wire::fake_socket().await;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut app = App::new("test", "/workspace", "/home", tx);
        app.rpc = Some(rpc);
        app.assistant_enabled = true;
        app.active = crate::app::Active::Thread("thread".into());
        app.side_view = Side::Assistant;
        app.side_rect.set(ratatui::layout::Rect::new(0, 0, 36, 30));
        sync(&mut app);
        let list: Value =
            serde_json::from_str(peer.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        // A malformed response follows the same failure path as an RPC error.
        peer.send(Message::text(
            json!({
                "_tag": "Exit", "requestId": list["id"],
                "exit": {"_tag": "Success", "value": null}
            })
            .to_string(),
        ))
        .await
        .unwrap();
        app.handle(rx.recv().await.unwrap());
        assert_eq!(app.assistant.error, Some("assistant.accountsFailed"));
        assert!(app.assistant.task.is_none());
        let retry_at = app.assistant.retry_after.unwrap();
        sync_at(&mut app, retry_at - Duration::from_secs(5));
        assert!(app.assistant.task.is_none());
        sync_at(&mut app, retry_at - Duration::from_nanos(1));
        assert!(app.assistant.task.is_none());
        sync_at(&mut app, retry_at);
        assert!(app.assistant.task.is_some());
        let retry: Value =
            serde_json::from_str(peer.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(retry["tag"], "assistantInbox.accounts.list");
        peer.send(Message::text(
            json!({
                "_tag": "Exit", "requestId": retry["id"],
                "exit": {"_tag": "Success", "value": []}
            })
            .to_string(),
        ))
        .await
        .unwrap();
        app.handle(rx.recv().await.unwrap());
        assert!(app.assistant.accounts_loaded);
        assert!(app.assistant.error.is_none());
    }

    #[tokio::test]
    async fn hiding_view_interrupts_selected_accounts_stream() {
        let (rpc, mut peer) = crate::wire::fake_socket().await;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut app = App::new("test", "/workspace", "/home", tx);
        app.rpc = Some(rpc);
        app.active = crate::app::Active::Thread("thread".into());
        app.link = crate::app::LinkStatus::Online;
        app.side_view = Side::Assistant;
        app.side_rect.set(ratatui::layout::Rect::new(0, 0, 36, 30));
        let decode = |frame: Message| {
            serde_json::from_str::<serde_json::Value>(frame.to_text().unwrap()).unwrap()
        };
        app.probe_assistant_status();
        let status = decode(peer.next().await.unwrap().unwrap());
        assert_eq!(status["tag"], "assistantInbox.status");
        assert!(!app.assistant_enabled);
        peer.send(Message::text(
            json!({
                "_tag": "Exit", "requestId": status["id"],
                "exit": {"_tag": "Success", "value": {"enabled": true}}
            })
            .to_string(),
        ))
        .await
        .unwrap();
        app.handle(rx.recv().await.unwrap());
        assert!(app.assistant_enabled);
        sync(&mut app);
        let list = decode(peer.next().await.unwrap().unwrap());
        assert_eq!(list["tag"], "assistantInbox.accounts.list");
        peer.send(Message::text(json!({
            "_tag": "Exit", "requestId": list["id"], "exit": {"_tag": "Success", "value": [
                {"accountKey": "first", "label": "First", "loggedIn": true, "isDefault": false},
                {"accountKey": "default", "label": "Default", "loggedIn": true, "isDefault": true}
            ]}
        }).to_string())).await.unwrap();
        app.handle(rx.recv().await.unwrap());
        let stream = decode(peer.next().await.unwrap().unwrap());
        assert_eq!(stream["tag"], "assistantInbox.subscribe");
        assert_eq!(stream["payload"]["accountKey"], "default");
        app.side_open = false;
        sync(&mut app);
        let interrupt = decode(peer.next().await.unwrap().unwrap());
        assert_eq!(interrupt["_tag"], "Interrupt");
        assert_eq!(interrupt["requestId"], stream["id"]);
    }
}
