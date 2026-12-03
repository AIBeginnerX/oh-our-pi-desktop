//! `/limit-resume`: switch "continue automatically after a usage limit" on or off for the open
//! thread, or show whether it is on. The setting lives in the server's settings
//! (`limitResumeThreads`, the ids of the threads that have it on, changed by a one-thread
//! `limitResumeThread` patch); the server itself sends the one
//! "continue" after the limit resets, so this client only writes the list and shows the state.

use crate::app::{Active, App};
use crate::crew_text::text;
use crate::i18n::tr;
use crate::notes::Tone;
use crate::server_settings::{self, Patched};
use serde_json::{Value, json};

const FIELD: &str = "limitResumeThreads";
/// The patch names one thread and a flag; the server adds or removes that id in its stored list,
/// so two devices changing different threads cannot overwrite each other.
const PATCH_FIELD: &str = "limitResumeThread";

fn enabled(settings: &Value, thread_id: &str) -> bool {
    settings[FIELD]
        .as_array()
        .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(thread_id)))
}

fn state_line(is_enabled: bool) -> String {
    let state = text(if is_enabled {
        "session.c.limitResumeOnState"
    } else {
        "session.c.limitResumeOffState"
    });
    format!("{}: {state}", text("session.c.limitResumeLabel"))
}

fn show(app: &mut App, thread_id: &str) {
    let on = enabled(&app.config["settings"], thread_id);
    app.note(
        Tone::Info,
        text("session.c.limitResumeLabel"),
        vec![
            state_line(on),
            text("session.c.limitResumeDescription").to_string(),
            "/limit-resume [on|off]".to_string(),
        ],
    );
}

fn supports_limit_resume(app: &App, thread_id: &str) -> bool {
    if !app.conv.loaded || app.conv.thread_id != thread_id {
        return false;
    }
    let Some(instance) = app.conv.thread.model_selection["instanceId"].as_str() else {
        return false;
    };
    let driver = app.config["providers"]
        .as_array()
        .and_then(|providers| providers.iter().find(|p| p["instanceId"] == instance))
        .and_then(|p| p["driver"].as_str());
    matches!(driver, Some("claudeAgent" | "codex"))
}

pub fn run(app: &mut App, argument: &str) {
    let thread_id = match &app.active {
        Active::Thread(id) => id.clone(),
        Active::Draft(_) => {
            app.notice = Some(text("session.c.limitResumeThread").into());
            return;
        }
        Active::None => {
            app.notice = Some(tr("notice.pickFirst").into());
            return;
        }
    };
    let requested = match argument.trim().to_lowercase().as_str() {
        "" => {
            show(app, &thread_id);
            return;
        }
        "on" => true,
        "off" => false,
        _ => {
            app.say(Tone::Info, text("session.c.limitResumeUsage"));
            return;
        }
    };
    if requested && !supports_limit_resume(app, &thread_id) {
        app.notice = Some(tr("notice.limitResumeUnsupported").into());
        return;
    }
    let id = thread_id.clone();
    server_settings::patch(
        app,
        move |current| {
            (enabled(current, &id) != requested)
                .then(|| json!({PATCH_FIELD: {"threadId": id, "enabled": requested}}))
        },
        move |app, result| {
            if app.active != Active::Thread(thread_id.clone()) {
                return;
            }
            match result {
                Err(message) => {
                    let line = format!("{}: {message}", text("session.c.limitResumeSaveFailed"));
                    app.say(Tone::Error, &line);
                }
                Ok(Patched { after, .. }) => {
                    let line = text(if enabled(&after, &thread_id) {
                        "session.c.limitResumeOn"
                    } else {
                        "session.c.limitResumeOff"
                    });
                    app.say(Tone::Done, line);
                }
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server_settings::fake;

    async fn on_thread(
        fake: &fake::Fake,
    ) -> (App, tokio::sync::mpsc::UnboundedReceiver<crate::app::Msg>) {
        let (mut app, rx) = fake::connected(fake).await;
        app.active = Active::Thread("t1".into());
        app.conv = crate::state::Conversation::new("t1");
        app.conv.loaded = true;
        app.conv.thread.model_selection = json!({"instanceId": "custom", "model": "test"});
        app.config["providers"] = json!([{"instanceId": "custom", "driver": "codex"}]);
        (app, rx)
    }

    /// The patches sent, in order: the fake only merges them, it does not apply the add/remove.
    fn sent(fake: &fake::Fake) -> Vec<Value> {
        fake.called(server_settings::UPDATE_SETTINGS)
            .into_iter()
            .map(|call| call["patch"].clone())
            .collect()
    }

    fn updates(fake: &fake::Fake) -> usize {
        fake.called(server_settings::UPDATE_SETTINGS).len()
    }

    #[tokio::test]
    async fn limit_resume_on_sends_only_this_thread_and_the_flag() {
        let fake = fake::start(json!({FIELD: ["other"]})).await;
        let (mut app, mut rx) = on_thread(&fake).await;
        run(&mut app, "on");
        fake::pump(&mut app, &mut rx, |a| !a.notes.is_empty()).await;
        assert_eq!(
            sent(&fake),
            vec![json!({"limitResumeThread": {"threadId": "t1", "enabled": true}})]
        );
    }

    #[tokio::test]
    async fn limit_resume_rejects_on_for_an_unsupported_driver() {
        let fake = fake::start(json!({FIELD: []})).await;
        let (mut app, mut rx) = on_thread(&fake).await;
        app.config["providers"][0]["driver"] = json!("cursor");
        run(&mut app, "on");
        fake::pump(&mut app, &mut rx, |a| {
            a.notice.is_some() || !a.notes.is_empty()
        })
        .await;
        assert_eq!(updates(&fake), 0);
        assert_eq!(
            app.notice.as_deref(),
            Some(tr("notice.limitResumeUnsupported"))
        );
    }

    #[tokio::test]
    async fn limit_resume_off_sends_enabled_false_for_this_thread() {
        let fake = fake::start(json!({FIELD: ["other", "t1", "third"]})).await;
        let (mut app, mut rx) = on_thread(&fake).await;
        app.config["providers"][0]["driver"] = json!("cursor");
        run(&mut app, "off");
        fake::pump(&mut app, &mut rx, |a| !a.notes.is_empty()).await;
        assert_eq!(
            sent(&fake),
            vec![json!({"limitResumeThread": {"threadId": "t1", "enabled": false}})]
        );
    }

    #[tokio::test]
    async fn limit_resume_already_on_or_off_sends_nothing() {
        let fake = fake::start(json!({FIELD: ["t1"]})).await;
        let (mut app, mut rx) = on_thread(&fake).await;
        run(&mut app, "on");
        fake::pump(&mut app, &mut rx, |a| !a.notes.is_empty()).await;
        fake.settings.lock().unwrap()[FIELD] = json!(["other"]);
        run(&mut app, "off");
        fake::pump(&mut app, &mut rx, |a| a.notes.len() >= 2).await;
        assert_eq!(updates(&fake), 0);
    }

    #[tokio::test]
    async fn limit_resume_shows_the_state_without_writing() {
        let fake = fake::start(json!({FIELD: ["t1"]})).await;
        let (mut app, _rx) = on_thread(&fake).await;
        run(&mut app, "");
        assert_eq!(app.notes.len(), 1);
        assert!(updates(&fake) == 0 && fake.called(server_settings::GET_SETTINGS).is_empty());
    }

    #[tokio::test]
    async fn limit_resume_without_a_thread_says_so() {
        let fake = fake::start(json!({})).await;
        let (mut app, _rx) = fake::connected(&fake).await;
        app.active = Active::None;
        run(&mut app, "on");
        assert_eq!(app.notice.as_deref(), Some(tr("notice.pickFirst")));
        assert_eq!(updates(&fake), 0);
    }

    #[tokio::test]
    async fn limit_resume_with_a_bad_argument_prints_usage_and_changes_nothing() {
        let fake = fake::start(json!({FIELD: ["t1"]})).await;
        let (mut app, _rx) = on_thread(&fake).await;
        run(&mut app, "maybe");
        assert_eq!(app.notes.len(), 1);
        assert_eq!(updates(&fake), 0);
    }
}
