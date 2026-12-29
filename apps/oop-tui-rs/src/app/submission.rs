//! Composer submission, turn preferences, and sending.

use super::{Active, App, Focus, draft_key, json};
use crate::cmd_attach::File;
use crate::commands::{self, Bootstrap, Ctx, Turn};
use crate::i18n::tr;
use crate::settings;
use crate::state::{Choice, first_usable_model, model_name, usable_models, with_option};
use crate::text::new_id;
use serde_json::Value;

/// A queued message that was sent.
pub(super) struct QueuedSend {
    thread: String,
    text: String,
    files: Vec<File>,
    /// The send failed and the message is back at the front of its queue.
    returned: bool,
}

impl App {
    pub(super) fn pick_model(&mut self, instance_id: &str, model: &str) {
        let selection = json!({"instanceId": instance_id, "model": model});
        settings::write_last_model(&self.last_model_path, &selection);
        self.notice = Some(format!(
            "{}: {}",
            tr("notice.model"),
            model_name(&selection)
        ));
        self.model_override = Some(selection);
    }

    pub(super) fn pick_effort(&mut self, descriptor_id: &str, value: &str) {
        let Some(model) = self.current_model() else {
            return;
        };
        let selection = with_option(&model, descriptor_id, value);
        settings::write_last_model(&self.last_model_path, &selection);
        self.notice = Some(format!("{}: {value}", tr("notice.effort")));
        self.model_override = Some(selection);
    }

    pub(super) fn set_runtime_mode(&mut self, mode: &str) {
        if self.thread_id().is_some()
            && mode != self.conv.thread.runtime_mode
            && let Some(refusal) = crate::cmd_goal::mode_refusal(self, "session.c.whatPermission")
        {
            self.notice = Some(refusal);
            return;
        }
        let label = tr(&format!("mode.{mode}"));
        self.notice = Some(format!("{}: {label}", tr("notice.mode")));
        match self.thread_id() {
            Some(id) => {
                let command = commands::runtime_mode_set(&Ctx::fresh(), &id, mode);
                self.runtime_intent = Some(mode.to_string());
                self.dispatch(command, None, None);
            }
            None => self.draft_runtime_mode = Some(mode.to_string()),
        }
    }

    pub(super) fn set_interaction_mode(&mut self, mode: &str) {
        if self.thread_id().is_some()
            && mode != self.conv.thread.interaction_mode
            && let Some(refusal) = crate::cmd_goal::mode_refusal(self, "session.c.whatWorkMode")
        {
            self.notice = Some(refusal);
            return;
        }
        self.notice = Some(
            tr(if mode == "plan" {
                "notice.planOn"
            } else {
                "notice.planOff"
            })
            .into(),
        );
        match self.thread_id() {
            Some(id) => {
                let command = commands::interaction_mode_set(&Ctx::fresh(), &id, mode);
                self.interaction_intent = Some(mode.to_string());
                self.dispatch(command, None, None);
            }
            None => self.draft_interaction_mode = mode.to_string(),
        }
    }

    pub(super) fn interrupt(&mut self) {
        let Some(id) = self.thread_id() else {
            self.notice = Some(tr("notice.nothingRunning").into());
            return;
        };
        let turn = self.conv.session().and_then(|s| s.active_turn_id.clone());
        self.notice = Some(tr("notice.stopping").into());
        self.notifier.stop_requested(&id);
        let command = commands::turn_interrupt(&Ctx::fresh(), &id, turn.as_deref());
        if !self.dispatch(command, None, None) {
            return;
        }
        if self.memory_edit.is_some() {
            // The box holds a saved memory, not a message.
            self.queue_held = !self.queue.is_empty();
        } else {
            self.return_queue();
        }
    }

    /// Ctrl-C in the message box or a panel over it stops a running turn, as Esc does. False when
    /// there is none to stop, or it was already asked to: Ctrl-C then quits.
    pub(crate) fn stop_turn(&mut self) -> bool {
        let stops = self.focus == Focus::Composer
            && self.modal.is_none()
            && self.screen.is_none()
            && self.conv.busy()
            && self.has_connection()
            && self
                .thread_id()
                .is_some_and(|id| !self.notifier.stopping(&id));
        if stops {
            self.interrupt();
        }
        stops
    }

    // --- the queue --------------------------------------------------------------------------

    /// When the thread's session is in an error, the time of it.
    pub(super) fn session_error(&self) -> Option<String> {
        self.conv
            .session()
            .filter(|s| s.status == "error")
            .map(|s| s.updated_at.clone())
    }

    /// Sends the oldest waiting message, once the agent is idle and nothing holds the queue.
    pub(super) fn send_next_queued(&mut self) {
        if self.queue_held
            || self.conv.busy()
            || self.approval().is_some()
            || self.pending_input().is_some()
            || crate::cmd_history::undo_active(self)
            || crate::cmd_attach::blocks_queue(self)
            || !self.has_connection()
        {
            return;
        }
        let Some(thread) = self.thread_id() else {
            return;
        };
        let Some(text) = self.queue.pop_front() else {
            return;
        };
        self.front_leaves();
        let uploads = crate::cmd_attach::before_send(self, &text, Some(thread.clone()));
        if uploads && crate::cmd_attach::blocks_queue(self) {
            // The end of the upload sends the message or gives it back.
            return;
        }
        if !uploads && self.send(&text) {
            self.awaiting = Some(self.tick);
            self.track_queued(thread, text, Vec::new());
        } else {
            self.give_back(thread, text, Vec::new());
        }
    }

    /// Remembers the queued message just sent, to give it back if the server does not take it.
    pub(crate) fn track_queued(&mut self, thread: String, text: String, files: Vec<File>) {
        if let Some((id, _)) = &self.sent {
            let send = QueuedSend {
                thread,
                text,
                files,
                returned: false,
            };
            self.queue_sent.insert(id.clone(), send);
        }
    }

    /// Puts a queued message that was not sent back at the front of its thread's queue, and stops
    /// that queue.
    pub(crate) fn give_back(&mut self, thread: String, text: String, files: Vec<File>) {
        crate::cmd_attach::keep_with_queue(self, &thread, files);
        if self.thread_id().as_ref() == Some(&thread) {
            self.queue.push_front(text);
            self.queue_held = true;
        } else {
            self.queues.entry(thread).or_default().push_front(text);
        }
    }

    /// The front message leaves the queue on screen, with its files if it was given back with any.
    fn front_leaves(&mut self) {
        crate::cmd_attach::release_from_queue(self);
        let here = self.thread_id();
        self.queue_sent
            .retain(|_, send| !send.returned || Some(&send.thread) != here.as_ref());
    }

    /// The server did not take a message: a queued one goes back to its queue, and what waits
    /// behind any failed one stays put.
    pub(super) fn queued_send_failed(&mut self, message_id: &str) {
        let here = self.sent.as_ref().is_some_and(|(id, _)| id == message_id);
        if here && !self.queue.is_empty() {
            self.queue_held = true;
        }
        let Some(send) = self.queue_sent.get_mut(message_id) else {
            return;
        };
        send.returned = true;
        let (thread, text) = (send.thread.clone(), send.text.clone());
        let files = std::mem::take(&mut send.files);
        self.give_back(thread, text, files);
        self.drop_arrived();
    }

    /// Only the reply to a message was lost: it was given back, but it is in the conversation, so
    /// it leaves the queue.
    pub(super) fn drop_arrived(&mut self) {
        let here = self.thread_id();
        let messages = &self.conv.thread.messages;
        let Some(id) = self
            .queue_sent
            .iter()
            .find(|(id, send)| {
                send.returned
                    && Some(&send.thread) == here.as_ref()
                    && messages.iter().any(|m| m.id == **id)
            })
            .map(|(id, _)| id.clone())
        else {
            return;
        };
        let send = self.queue_sent.remove(&id);
        if self.queue.front() == send.as_ref().map(|s| &s.text) {
            self.queue.pop_front();
            crate::cmd_attach::drop_from_queue(self);
            self.queue_held &= !self.queue.is_empty();
        }
    }

    /// Enter on an empty box: a queue that was stopped goes on.
    fn resume_queue(&mut self) {
        self.drop_arrived();
        if self.queue.is_empty() {
            return;
        }
        if !self.has_connection() {
            self.notice = Some(tr("notice.offline").into());
            return;
        }
        self.queue_held = false;
        self.error_passed = self.session_error();
        self.notice = Some(if crate::cmd_attach::upload_failed(self) {
            tr("notice.queueNeedsFiles").into()
        } else {
            tr("notice.queued").into()
        });
        if self.awaiting.is_none() {
            self.send_next_queued();
        }
    }

    /// Up on an empty box: the newest waiting message comes back to be edited. False when there is
    /// none, or the box is in use.
    pub(crate) fn take_back_queued(&mut self) -> bool {
        if !self.input.is_empty() || self.memory_edit.is_some() {
            return false;
        }
        let Some(text) = self.queue.pop_back() else {
            return false;
        };
        self.input.paste(&text);
        if self.queue.is_empty() {
            self.front_leaves();
            self.queue_held = false;
        }
        true
    }

    /// Puts every waiting message back in the box, in order and in front of what is typed there.
    /// Returns how many there were.
    pub(crate) fn return_queue(&mut self) -> usize {
        let count = self.queue.len();
        self.front_leaves();
        while let Some(text) = self.queue.pop_back() {
            self.input.prepend(&text);
        }
        self.queue_held = false;
        count
    }

    /// The queue goes with its thread: the one being left keeps its messages, and the one being
    /// entered gets its own back, stopped.
    pub(super) fn switch_queue(&mut self, next: &Active) {
        if *next == self.active {
            return;
        }
        let left = std::mem::take(&mut self.queue);
        if let Some(key) = draft_key(&self.active).filter(|_| !left.is_empty()) {
            self.queues.insert(key, left);
        }
        self.queue = draft_key(next)
            .and_then(|key| self.queues.remove(&key))
            .unwrap_or_default();
        self.queue_held = !self.queue.is_empty();
        self.error_passed = None;
    }

    // --- sending ----------------------------------------------------------------------------

    /// What a new thread in `project_id` runs on: the last model picked (when this server still
    /// has it), else the project's default, else the first usable provider's default.
    pub(super) fn model_for(&self, project_id: &str) -> Option<Value> {
        if let Some(selection) = settings::read_last_model(&self.last_model_path)
            && usable_models(&self.config).iter().any(|m| {
                selection["instanceId"] == m.instance_id.as_str()
                    && selection["model"] == m.slug.as_str()
            })
        {
            return Some(selection);
        }
        let project = self.shell.projects.iter().find(|p| p.id == project_id)?;
        if let Some(selection) = project
            .default_model_selection
            .clone()
            .filter(|s| !s.is_null())
        {
            return Some(selection);
        }
        first_usable_model(&self.config)
            .map(|Choice { instance_id, model }| json!({"instanceId": instance_id, "model": model}))
    }

    pub(crate) fn has_connection(&self) -> bool {
        self.rpc.as_ref().is_some_and(|rpc| !rpc.is_closed())
    }

    pub(crate) fn submit(&mut self) {
        if self.memory_edit.is_some() {
            if !self.has_connection() {
                self.notice = Some(tr("notice.offline").into());
                return;
            }
            crate::cmd_memory::save_edit(self);
            return;
        }
        let text = self.input.text();
        let mut trimmed = text.trim().to_string();
        if trimmed.is_empty() {
            self.resume_queue();
            return;
        }
        let word = trimmed.split_whitespace().next().unwrap_or_default();
        if word.starts_with('/') && self.input.starts_with_slash() && !word[1..].contains('/') {
            let argument = trimmed[word.len()..].trim().to_string();
            let name = word[1..].to_lowercase();
            if !self.has_connection() && self.slash_needs_connection(&name, &argument) {
                self.notice = Some(tr("notice.offline").into());
                return;
            }
            if self.run_slash(&name, &argument) {
                self.input.take(name != "btw");
                return;
            }
            // Not ours: an installed provider skill goes out as the `$name` mention the composer
            // inserts, which each provider turns into its own invocation.
            let Some(name) = self.provider_skill(&word[1..]) else {
                self.notice = Some(tr("notice.unknownCommand").into());
                return;
            };
            trimmed = format!("${name} {argument}").trim_end().to_string();
        }
        let has_attachments = crate::cmd_attach::line(self).is_some();
        if has_attachments && !self.has_connection() {
            self.notice = Some(tr("notice.offline").into());
            return;
        }
        if has_attachments && self.conv.busy() {
            self.notice = Some(
                crate::panels_common::s(
                    "Wait for the current turn before sending attachments.",
                    "현재 작업이 끝난 뒤 첨부를 전송하세요.",
                )
                .into(),
            );
            return;
        }
        match &self.active {
            Active::None => self.notice = Some(tr("notice.pickFirst").into()),
            Active::Thread(_) if self.conv.busy() => {
                if !self.has_connection() {
                    self.notice = Some(tr("notice.offline").into());
                    return;
                }
                self.queue.push_back(trimmed);
                self.input.take(true);
                self.notice = Some(
                    tr(if self.queue_held {
                        "notice.queueHeld"
                    } else {
                        "notice.queued"
                    })
                    .into(),
                );
            }
            _ => {
                if self.send(&trimmed) {
                    self.input.take(true);
                }
            }
        }
    }

    /// Commands that use the open connection. Local pickers and draft-only edits work offline.
    fn slash_needs_connection(&self, name: &str, argument: &str) -> bool {
        let in_thread = matches!(self.active, Active::Thread(_));
        match name {
            "btw" => crate::cmd_btw::question_target(self, argument).is_ok(),
            "goal" => !matches!(self.active, Active::None) && !argument.is_empty(),
            "autofix" => in_thread && matches!(argument, "on" | "off"),
            "limit-resume" => in_thread && matches!(argument, "on" | "off"),
            "mode" => in_thread && commands::parse_runtime_mode(argument).is_some(),
            "plan" | "default" | "implement" | "continue" | "diff" | "undo" | "history" => {
                in_thread
            }
            "memory" => matches!(argument, "" | "saved" | "analyse"),
            "skills" => {
                let mut words = argument.split_whitespace();
                matches!(
                    (words.next(), words.next(), words.next()),
                    (None, ..) | (Some("install"), Some(_), None)
                )
            }
            "crew" => {
                let mut words = argument.split_whitespace();
                match words.next().map(str::to_lowercase).as_deref() {
                    Some("scorecard" | "stop" | "default") => true,
                    Some("on" | "off" | "reset") => in_thread,
                    Some("preset") => in_thread && words.next().is_some(),
                    Some("model") => in_thread && words.nth(1).is_some(),
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// The name of the provider skill a typed `/word` calls, if some provider lists it as enabled
    /// and invocable by the user.
    pub(super) fn provider_skill(&self, word: &str) -> Option<String> {
        let model = self.current_model();
        let current = model.as_ref().and_then(|m| m["instanceId"].as_str());
        let providers = self.config["providers"].as_array()?;
        providers
            .iter()
            .filter(|p| p["instanceId"].as_str() == current)
            .chain(
                providers
                    .iter()
                    .filter(|p| p["instanceId"].as_str() != current),
            )
            .flat_map(|p| p["skills"].as_array().into_iter().flatten())
            .filter(|k| k["enabled"].as_bool().unwrap_or(true) && k["userInvocable"] != false)
            .filter_map(|k| k["name"].as_str())
            .find(|name| name.eq_ignore_ascii_case(word))
            .map(str::to_string)
    }

    /// Builds and sends one user message to the open thread or, from a draft, starts the thread.
    pub(crate) fn send(&mut self, text: &str) -> bool {
        if crate::cmd_attach::before_send(self, text, None) {
            return false;
        }
        if let Some(refusal) = crate::cmd_history::sending_blocked(self) {
            self.notice = Some(refusal);
            return false;
        }
        let runtime_mode = self.runtime_mode();
        let interaction_mode = self.interaction_mode();
        let message_id = new_id();
        let ctx = Ctx::fresh();
        let mut command = match self.active.clone() {
            Active::None => {
                self.notice = Some(tr("notice.pickFirst").into());
                return false;
            }
            Active::Draft(project_id) => {
                let Some(model) = self
                    .model_override
                    .clone()
                    .or_else(|| self.model_for(&project_id))
                else {
                    self.notice = Some(tr("notice.noProvider").into());
                    return false;
                };
                let thread_id = self.draft_id.clone().unwrap_or_else(new_id);
                let crew = self.draft_crew.clone();
                let mut command = commands::turn_start(
                    &ctx,
                    &Turn {
                        thread_id: &thread_id,
                        message_id: &message_id,
                        text,
                        model: Some(&model),
                        runtime_mode: &runtime_mode,
                        interaction_mode: &interaction_mode,
                        bootstrap: Some(Bootstrap {
                            project_id: &project_id,
                            crew: crew.as_ref(),
                        }),
                    },
                );
                command["message"]["attachments"] = json!(self.attachments.ready);
                self.notice = None;
                if !self.dispatch(command, Some(thread_id), None) {
                    return false;
                }
                self.draft_id = None;
                return true;
            }
            Active::Thread(thread_id) => commands::turn_start(
                &ctx,
                &Turn {
                    thread_id: &thread_id,
                    message_id: &message_id,
                    text,
                    model: self.model_override.as_ref(),
                    runtime_mode: &runtime_mode,
                    interaction_mode: &interaction_mode,
                    bootstrap: None,
                },
            ),
        };
        command["message"]["attachments"] = json!(self.attachments.ready);
        self.notice = None;
        if !self.dispatch(command, None, None) {
            return false;
        }
        self.scroll.set(0);
        self.sent = Some((message_id, self.tick));
        true
    }

    /// A request was sent and its message has not come back yet: no work of it exists, and the
    /// work before it is not this one's.
    pub fn request_pending(&self) -> bool {
        self.sent
            .as_ref()
            .is_some_and(|(id, _)| !self.conv.thread.messages.iter().any(|m| &m.id == id))
    }
}
