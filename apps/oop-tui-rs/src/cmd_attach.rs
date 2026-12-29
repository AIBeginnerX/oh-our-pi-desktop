//! Local files owned by each conversation draft; signed HTTP uploads precede a turn.
use crate::app::{Active, App, Modal, Msg, Pick};
use crate::panels_common::s;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

#[derive(Clone)]
pub struct File {
    path: PathBuf,
    metadata: Value,
}
#[derive(Default)]
pub struct State {
    pending: HashMap<String, Vec<File>>,
    failed_uploads: HashSet<String>,
    /// Files of the message at the front of a queue that was given back after its send failed:
    /// they go with that message, not with whatever is sent from the box meanwhile.
    queued: HashMap<String, Vec<File>>,
    busy: bool,
    /// The last upload begun. This state starts anew on another computer, so the end of an upload
    /// that is not this one belongs to a computer that was left.
    upload: String,
    pub ready: Vec<Value>,
}

pub(crate) fn blocks_queue(app: &App) -> bool {
    app.attachments.busy || upload_failed(app)
}

/// Files in the box could not be uploaded. The queue waits for them to be sent again or removed,
/// so that they do not go out with a waiting message.
pub(crate) fn upload_failed(app: &App) -> bool {
    app.attachments.failed_uploads.contains(&key(app))
}

/// Keeps `files` with the message just given back to the front of `thread`'s queue.
pub(crate) fn keep_with_queue(app: &mut App, thread: &str, files: Vec<File>) {
    if !files.is_empty() {
        let key = format!("thread:{thread}");
        app.attachments.queued.insert(key, files);
    }
}

/// The front message of the queue on screen is sent or goes back to the box, and its files too.
pub(crate) fn release_from_queue(app: &mut App) {
    let k = key(app);
    if let Some(files) = app.attachments.queued.remove(&k) {
        app.attachments
            .pending
            .entry(k)
            .or_default()
            .splice(0..0, files);
    }
}

/// The front message of the queue on screen had arrived with its files after all.
pub(crate) fn drop_from_queue(app: &mut App) {
    let k = key(app);
    app.attachments.queued.remove(&k);
}

fn key(app: &App) -> String {
    match &app.active {
        Active::Thread(id) => format!("thread:{id}"),
        Active::Draft(id) => format!("draft:{id}"),
        Active::None => String::new(),
    }
}
pub fn line(app: &App) -> Option<String> {
    let files = app.attachments.pending.get(&key(app))?;
    (!files.is_empty()).then(|| {
        format!(
            "📎 {} · {}",
            files.len(),
            files
                .iter()
                .map(|f| f.metadata["name"].as_str().unwrap_or("file"))
                .collect::<Vec<_>>()
                .join(", ")
        )
    })
}
/// Where `/attach` looks on this computer: `~/…` is the home folder, an absolute path is itself,
/// and a relative one starts at the project folder when that is here, else at the folder `oop`
/// runs in (a remote project's folder is on the other computer).
fn resolve(app: &App, argument: &str) -> PathBuf {
    if let Some(rest) = argument
        .strip_prefix("~/")
        .or_else(|| argument.strip_prefix("~\\"))
    {
        return crate::server::user_home().join(rest);
    }
    let path = PathBuf::from(argument);
    if path.is_absolute() {
        return path;
    }
    let project = PathBuf::from(app.workdir());
    let base = if project.is_dir() {
        project
    } else {
        std::env::current_dir().unwrap_or_default()
    };
    base.join(path)
}
fn validate(app: &App, argument: &str) -> Result<File, String> {
    let path = resolve(app, argument)
        .canonicalize()
        .map_err(|_| s("Attachment does not exist.", "첨부 파일이 없습니다."))?;
    let meta = path.metadata().map_err(|_| "Cannot read attachment.")?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .trim();
    let mime = match path
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "txt" | "log" | "md" => "text/plain",
        _ => "application/octet-stream",
    };
    let image = mime.starts_with("image/");
    if !meta.is_file()
        || meta.len() == 0
        || meta.len() > (if image { 10 } else { 50 }) * 1024 * 1024
        || name.is_empty()
        || name.chars().count() > 255
    {
        return Err(s("Invalid attachment: use a nonempty file, at most 10 MiB for images or 50 MiB for files (name up to 255 characters).", "빈 파일은 첨부할 수 없습니다. 이미지 10 MiB·파일 50 MiB·이름 255자 이내여야 합니다.").into());
    }
    let metadata = json!({"type": if image {"image"} else {"file"}, "name": name, "mimeType": mime, "sizeBytes": meta.len()});
    Ok(File { path, metadata })
}
pub fn run(app: &mut App, argument: &str) {
    if app.attachments.busy {
        app.notice = Some(s("Attachment upload in progress.", "첨부 업로드 중입니다.").into());
        return;
    }
    let k = key(app);
    if k.is_empty() {
        app.notice = Some(s("Pick a project first.", "프로젝트를 먼저 선택하세요.").into());
        return;
    }
    if argument.is_empty() {
        if line(app).is_none() {
            app.notice = Some(
                s(
                    "No attachments. Usage: /attach <path>",
                    "첨부 파일이 없습니다. 사용법: /attach <경로>",
                )
                .into(),
            );
            return;
        }
        let files = app.attachments.pending.entry(k).or_default();
        let mut items: Vec<String> = files
            .iter()
            .map(|f| {
                format!(
                    "{} {}",
                    s("Remove", "제거"),
                    f.metadata["name"].as_str().unwrap_or("file")
                )
            })
            .collect();
        items.push(s("Clear all attachments", "첨부 모두 제거").into());
        app.modal = Some(Modal::Pick(Pick {
            id: "attach",
            title: s("Attachments", "첨부 파일").into(),
            cursor: 0,
            items,
            data: vec![],
            typed: None,
        }));
        return;
    }
    match validate(app, argument) {
        Err(e) => app.notice = Some(e),
        Ok(file) => {
            let files = app.attachments.pending.entry(k).or_default();
            let images: u64 = files
                .iter()
                .filter(|f| f.metadata["type"] == "image")
                .map(|f| f.metadata["sizeBytes"].as_u64().unwrap_or(0))
                .sum();
            if files.len() >= 100
                || images
                    + if file.metadata["type"] == "image" {
                        file.metadata["sizeBytes"].as_u64().unwrap_or(0)
                    } else {
                        0
                    }
                    > 80 * 1024 * 1024
            {
                app.notice = Some(
                    s(
                        "Limit: 100 attachments and 80 MiB of images.",
                        "최대 100개·이미지 합계 80 MiB입니다.",
                    )
                    .into(),
                );
            } else {
                files.push(file);
                app.notice = line(app);
            }
        }
    }
}
pub fn picked(app: &mut App, _: &Pick, index: usize) {
    if app.attachments.busy {
        return;
    }
    let k = key(app);
    if let Some(files) = app.attachments.pending.get_mut(&k) {
        if index < files.len() {
            files.remove(index);
        } else {
            files.clear();
        }
        if files.is_empty() {
            app.attachments.failed_uploads.remove(&k);
        }
    }
}
/// Starts the upload of the files in the box, which sends `text` once it is done; false when there
/// is nothing to upload first. `queued` is the thread whose queue the message came from: it goes
/// back there when it is not sent.
pub fn before_send(app: &mut App, text: &str, queued: Option<String>) -> bool {
    if !app.attachments.ready.is_empty() {
        return false;
    }
    if app.attachments.busy {
        return true;
    }
    let k = key(app);
    let Some(files) = app
        .attachments
        .pending
        .get(&k)
        .filter(|f| !f.is_empty())
        .cloned()
    else {
        return false;
    };
    let (Some(rpc), Some(origin), Some(bearer)) =
        (app.rpc.clone(), app.origin.clone(), app.bearer.clone())
    else {
        app.notice = Some(
            s(
                "Attachments need a connected HTTP server.",
                "첨부하려면 HTTP 서버에 연결해야 합니다.",
            )
            .into(),
        );
        return true;
    };
    let prefix = app
        .remote
        .as_ref()
        .map(|r| crate::gateway::environment_prefix(&r.environment_id))
        .unwrap_or_default();
    let id = crate::text::new_id();
    app.attachments.busy = true;
    app.attachments.upload = id.clone();
    app.notice = Some(s("Uploading attachments…", "첨부 업로드 중…").into());
    let tx = app.sender();
    let text = text.to_string();
    tokio::spawn(async move {
        let result = upload(&rpc, &origin, &bearer, &prefix, files).await;
        let _ = tx.send(Msg::Ext(Box::new(move |app| {
            if app.attachments.upload != id {
                return;
            }
            app.attachments.busy = false;
            match result {
                Ok(ready)
                    if key(app) == k
                        && app.origin.as_deref() == Some(origin.as_str())
                        && app.bearer.as_deref() == Some(bearer.as_str())
                        && app
                            .remote
                            .as_ref()
                            .map(|r| crate::gateway::environment_prefix(&r.environment_id))
                            .unwrap_or_default()
                            == prefix =>
                {
                    app.attachments.ready = ready;
                    if app.send(&text) {
                        app.awaiting = Some(app.tick);
                        let files = app.attachments.pending.remove(&k).unwrap_or_default();
                        app.attachments.failed_uploads.remove(&k);
                        if let Some(thread) = queued {
                            app.track_queued(thread, text.clone(), files);
                        }
                        if app.input.text().trim() == text {
                            app.input.take(true);
                        }
                    } else if let Some(thread) = queued {
                        let files = app.attachments.pending.remove(&k).unwrap_or_default();
                        app.give_back(thread, text, files);
                    }
                    app.attachments.ready.clear();
                }
                failed if queued.is_some() => {
                    let files = app.attachments.pending.remove(&k).unwrap_or_default();
                    app.give_back(queued.unwrap_or_default(), text, files);
                    app.notice = Some(match failed {
                        Ok(_) => s(
                            "A waiting message was not sent because its thread was left. It is back in that thread's queue.",
                            "스레드를 떠나서 대기 메시지를 보내지 않았습니다. 그 스레드의 대기열에 되돌려 놓았습니다.",
                        )
                        .into(),
                        Err(reason) => format!(
                            "{} {reason}",
                            s(
                                "Attachment upload failed; the message is back in the queue with its files:",
                                "첨부 업로드 실패·메시지와 파일을 대기열에 되돌렸습니다:"
                            )
                        ),
                    });
                }
                Ok(_) => {
                    app.notice = Some(
                        s(
                            "Draft changed; return to the original draft and send again.",
                            "초안이 바뀌었습니다. 원래 초안으로 돌아가 다시 전송하세요.",
                        )
                        .into(),
                    )
                }
                Err(reason) => {
                    if app.attachments.pending.contains_key(&k) {
                        app.attachments.failed_uploads.insert(k.clone());
                    }
                    let current = key(app) == k;
                    if current && app.input.is_empty() {
                        app.input.set(&text);
                    }
                    let hint = if current && app.input.text().trim() != text {
                        s(
                            " Use ↑ on the first line to recall the message from input history.",
                            " 첫 줄에서 ↑를 눌러 입력 기록의 메시지를 불러오세요.",
                        )
                    } else {
                        ""
                    };
                    app.notice = Some(format!(
                        "{} {reason}{hint}",
                        s(
                            "Attachment upload failed; draft and files kept:",
                            "첨부 업로드 실패·초안과 파일 유지:"
                        )
                    ))
                }
            }
        })));
    });
    true
}
async fn upload(
    rpc: &crate::wire::Rpc,
    origin: &str,
    bearer: &str,
    prefix: &str,
    files: Vec<File>,
) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for file in files {
        let bytes = std::fs::read(&file.path).map_err(|_| "Cannot read attachment")?;
        if bytes.len() as u64 != file.metadata["sizeBytes"].as_u64().unwrap_or(0) {
            return Err("Attachment changed".into());
        }
        let answer = rpc
            .call("attachments.createUploadUrl", file.metadata.clone())
            .await
            .map_err(|_| "Could not create attachment upload URL")?;
        let path = answer["relativeUrl"].as_str().ok_or("Missing upload URL")?;
        if !path.starts_with("/api/attachments/upload/") || path.contains(['\r', '\n']) {
            return Err("Unsupported upload URL".into());
        }
        let id = answer["attachmentId"]
            .as_str()
            .ok_or("Missing attachment id")?;
        if id.is_empty()
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("Invalid attachment id".into());
        }
        let response = crate::http::request(
            "POST",
            origin,
            &format!("{prefix}{path}"),
            &[("Authorization", format!("Bearer {bearer}"))],
            Some((file.metadata["mimeType"].as_str().unwrap(), bytes)),
            std::time::Duration::from_secs(120),
        )
        .await
        .map_err(
            |_| "HTTP upload unavailable; check local/SSH forward or relay/gateway connection",
        )?;
        if !(200..300).contains(&response.status) {
            return Err(format!("Upload rejected ({})", response.status));
        }
        let mut metadata = file.metadata;
        metadata["id"] = json!(id);
        out.push(metadata);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cmd_history::testkit::{connected, serve};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn attach_validate_list_remove_clear_and_isolate() {
        let (port, _) = serve(|_, _| None).await;
        let (mut app, _) = connected(port, json!({"id":"t1","messages":[]}), false).await;
        let root = std::env::temp_dir().join(crate::text::new_id());
        std::fs::create_dir_all(&root).unwrap();
        app.cwd = root.to_string_lossy().into();
        app.conv.thread.worktree_path = Some(app.cwd.clone());
        run(&mut app, "missing.txt");
        assert!(app.notice.is_some());
        assert!(line(&app).is_none());
        std::fs::write(root.join("log.txt"), "abc").unwrap();
        run(&mut app, "log.txt");
        assert!(
            line(&app).is_some(),
            "{:?} workdir={}",
            app.notice,
            app.workdir()
        );
        assert!(line(&app).unwrap().contains("log.txt"));
        app.active = Active::Thread("other".into());
        assert!(line(&app).is_none());
        app.active = Active::Thread("t1".into());
        run(&mut app, "");
        let Some(Modal::Pick(pick)) = app.modal.take() else {
            panic!("picker")
        };
        picked(&mut app, &pick, 0);
        assert!(line(&app).is_none());
        run(&mut app, "log.txt");
        run(&mut app, "log.txt");
        picked(&mut app, &pick, 2);
        assert!(line(&app).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn attach_takes_a_file_outside_the_project_and_a_remote_project() {
        let (port, _) = serve(|_, _| None).await;
        let (mut app, _) = connected(port, json!({"id":"t1","messages":[]}), false).await;
        // A remote project: its folder does not exist on this computer.
        app.cwd = "/nonexistent/remote/project".into();
        app.conv.thread.worktree_path = Some(app.cwd.clone());
        run(&mut app, "");
        assert!(app.modal.is_none(), "nothing to remove, so no picker");
        assert!(app.notice.as_deref().is_some_and(|n| n.contains("/attach")));
        let elsewhere = std::env::temp_dir().join(crate::text::new_id());
        std::fs::create_dir_all(&elsewhere).unwrap();
        let shot = elsewhere.join("shot.png");
        std::fs::write(&shot, "png").unwrap();
        run(&mut app, &shot.to_string_lossy());
        assert!(
            line(&app).is_some_and(|l| l.contains("shot.png")),
            "{:?}",
            app.notice
        );
        std::fs::remove_dir_all(elsewhere).unwrap();
    }

    async fn transfer(success: bool, queued: bool, second: Option<&str>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let http = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut seen = Vec::new();
            let mut buf = [0; 4096];
            loop {
                let n = socket.read(&mut buf).await.unwrap();
                assert!(n > 0);
                seen.extend_from_slice(&buf[..n]);
                if let Some(i) = seen.windows(4).position(|x| x == b"\r\n\r\n")
                    && seen.len() >= i + 7
                {
                    break;
                }
            }
            assert!(seen.starts_with(b"POST /api/attachments/upload/signed HTTP/1.1"));
            assert!(seen.ends_with(b"abc"));
            let response = if success {
                b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".as_slice()
            } else {
                b"HTTP/1.1 500 Error\r\nContent-Length: 0\r\n\r\n".as_slice()
            };
            socket.write_all(response).await.unwrap();
        });
        let (port, seen) = serve(|tag, _| match tag {
            "attachments.createUploadUrl" => Some(Ok(json!({"attachmentId":"upload-1","relativeUrl":"/api/attachments/upload/signed","expiresAt":1767226200000u64}))),
            "orchestration.dispatchCommand" => Some(Ok(json!({}))),
            _ => None,
        }).await;
        let (mut app, mut rx) = connected(port, json!({"id":"t1","messages":[]}), false).await;
        let root = std::env::temp_dir().join(crate::text::new_id());
        std::fs::create_dir_all(&root).unwrap();
        app.cwd = root.to_string_lossy().into();
        app.conv.thread.worktree_path = Some(app.cwd.clone());
        app.origin = Some(origin);
        std::fs::write(root.join("log.txt"), "abc").unwrap();
        let session = |sequence, status| Msg::Thread {
            id: "t1".into(),
            item: json!({"kind": "event", "event": {
                "sequence": sequence, "type": "thread.session-set",
                "occurredAt": "2026-01-01T00:00:00.000Z",
                "payload": {"session": {"status": status, "updatedAt": "x"}},
            }}),
        };
        app.input.set("hello");
        if queued {
            app.handle(session(6, "running"));
            app.submit();
            assert_eq!(app.queue.len(), 1);
            if let Some(text) = second {
                app.input.set(text);
                app.submit();
                assert_eq!(app.queue.len(), 2);
            }
            run(&mut app, "log.txt");
            app.handle(session(7, "ready"));
            assert!(app.attachments.busy);
            if !success && second.is_some() {
                app.input.set("newer draft");
            }
        } else {
            run(&mut app, "log.txt");
            assert!(!app.send("hello"));
        }
        while app.attachments.busy {
            app.handle(rx.recv().await.unwrap());
        }
        http.await.unwrap();
        if queued {
            // An event can arrive before the upload callback's turn starts running.
            app.handle(session(8, "ready"));
            assert!(!app.attachments.busy, "a failed upload was started again");
            if second.is_none() && success {
                assert!(app.queue.is_empty());
            }
            assert_eq!(
                app.log
                    .iter()
                    .filter(|c| c["type"] == "thread.turn.start")
                    .count(),
                usize::from(success),
            );
            if success && let Some(text) = second {
                assert_eq!(app.log[0]["message"]["text"], "hello");
                assert_eq!(app.queue.front().map(String::as_str), Some(text));
                crate::cmd_history::undo(&mut app);
                assert_eq!(
                    app.notice.as_deref(),
                    Some(s(
                        "You cannot undo while work is running. Press Esc to interrupt, then run /undo again.",
                        "작업 중에는 되돌릴 수 없습니다. Esc로 중단한 뒤 다시 /undo 하세요.",
                    )),
                );
                app.handle(session(9, "running"));
                assert_eq!(app.log.len(), 1);
                app.handle(session(10, "ready"));
                assert!(app.queue.is_empty());
                assert_eq!(app.log.len(), 2);
                assert_eq!(app.log[1]["type"], "thread.turn.start");
                assert_eq!(app.log[1]["message"]["text"], text);
            }
        }
        if success {
            assert!(line(&app).is_none());
            assert!(app.input.text().is_empty());
            // Drain the dispatch receipt, proving the server received the command.
            loop {
                if seen
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(tag, _)| tag == "orchestration.dispatchCommand")
                {
                    break;
                }
                app.handle(rx.recv().await.unwrap());
            }
            let records = seen.lock().unwrap();
            let (_, payload) = records
                .iter()
                .find(|(tag, _)| tag == "orchestration.dispatchCommand")
                .unwrap();
            assert_eq!(payload["message"]["attachments"][0]["id"], "upload-1");
        } else {
            if let Some(text) = second {
                assert_eq!(app.queue, ["hello", text]);
                assert_eq!(app.input.text(), "newer draft");
                assert!(app.input.history_back());
                assert!(app.input.history_back());
                assert_eq!(app.input.text(), "hello");
                assert!(app.input.history_forward());
                assert!(app.input.history_forward());
                assert_eq!(app.input.text(), "newer draft");
            } else if queued {
                assert_eq!(app.queue, ["hello"]);
                assert!(app.input.is_empty());
                // Taken back to the box, the message has its file again.
                assert!(app.take_back_queued());
                assert_eq!(app.input.text(), "hello");
                assert!(line(&app).is_some());
            } else {
                assert_eq!(app.input.text(), "hello");
                assert!(line(&app).is_some());
            }
            assert!(
                !seen
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(tag, _)| tag == "orchestration.dispatchCommand")
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn queued_attachment_is_sent_once_even_if_a_thread_event_arrives() {
        transfer(true, true, None).await;
    }

    #[tokio::test]
    async fn queued_attachment_waits_for_its_turn_before_sending_the_next_message() {
        transfer(true, true, Some("second")).await;
    }

    #[tokio::test]
    async fn queued_attachment_failure_does_not_retry_on_thread_events() {
        transfer(false, true, None).await;
    }

    #[tokio::test]
    async fn queued_attachment_failure_keeps_newer_draft_and_pauses_the_queue() {
        transfer(false, true, Some("second")).await;
    }

    #[tokio::test]
    async fn attach_send_uploads_and_clears() {
        transfer(true, false, None).await;
    }
    #[tokio::test]
    async fn attach_failure_keeps_draft_and_sends_nothing() {
        transfer(false, false, None).await;
    }

    /// Thread t1 with "first" and "second" waiting, log.txt attached, and the turn over, so the
    /// upload for "first" is under way. The upload server answers with `statuses` in turn, and the
    /// first `refusals` turn starts are refused.
    async fn uploading(
        statuses: &'static [u16],
        refusals: usize,
    ) -> (App, tokio::sync::mpsc::UnboundedReceiver<Msg>, PathBuf) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            for status in statuses {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut seen = Vec::new();
                let mut buf = [0; 4096];
                while !seen.ends_with(b"\r\n\r\nabc") {
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0);
                    seen.extend_from_slice(&buf[..n]);
                }
                let answer = format!("HTTP/1.1 {status} X\r\nContent-Length: 0\r\n\r\n");
                socket.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let refused = std::sync::atomic::AtomicUsize::new(0);
        let (port, _) = serve(move |tag, _| match tag {
            "attachments.createUploadUrl" => Some(Ok(json!({"attachmentId":"upload-1","relativeUrl":"/api/attachments/upload/signed","expiresAt":1767226200000u64}))),
            "orchestration.dispatchCommand" => {
                let n = refused.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                Some(if n < refusals { Err("refused".into()) } else { Ok(json!({})) })
            }
            _ => None,
        })
        .await;
        let (mut app, rx) = connected(port, json!({"id":"t1","messages":[]}), false).await;
        let root = std::env::temp_dir().join(crate::text::new_id());
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("log.txt"), "abc").unwrap();
        app.origin = Some(origin);
        app.focus = crate::app::Focus::Composer;
        session(&mut app, 6, "running");
        for text in ["first", "second"] {
            app.input.set(text);
            app.submit();
        }
        run(&mut app, &root.join("log.txt").to_string_lossy());
        assert!(line(&app).is_some());
        session(&mut app, 7, "ready");
        assert!(app.attachments.busy);
        (app, rx, root)
    }

    fn session(app: &mut App, sequence: u64, status: &str) {
        app.handle(Msg::Thread {
            id: app.thread_id().unwrap(),
            item: json!({"kind": "event", "event": {
                "sequence": sequence, "type": "thread.session-set",
                "occurredAt": "2026-01-01T00:00:00.000Z",
                "payload": {"session": {"status": status, "updatedAt": "x"}},
            }}),
        });
    }

    async fn until(
        app: &mut App,
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<Msg>,
        done: impl Fn(&App) -> bool,
    ) {
        while !done(app) {
            crate::cmd_history::testkit::next(app, rx).await;
        }
    }

    /// Every message sent: its text and how many files went with it.
    fn sent(app: &App) -> Vec<(&str, usize)> {
        app.log
            .iter()
            .filter(|c| c["type"] == "thread.turn.start")
            .map(|c| {
                (
                    c["message"]["text"].as_str().unwrap(),
                    c["message"]["attachments"].as_array().unwrap().len(),
                )
            })
            .collect()
    }

    /// Enter on the empty box sends "first" with its file, and "second" goes after it without.
    async fn goes_on_in_order(
        app: &mut App,
        rx: &mut tokio::sync::mpsc::UnboundedReceiver<Msg>,
        before: &[(&str, usize)],
    ) {
        assert_eq!(app.queue, ["first", "second"]);
        assert!(app.queue_held);
        assert_eq!(sent(app), before);
        app.submit();
        until(app, rx, |app| sent(app).len() > before.len()).await;
        assert!(line(app).is_none());
        session(app, 20, "running");
        session(app, 21, "ready");
        assert_eq!(sent(app), [before, &[("first", 1), ("second", 0)]].concat());
    }

    #[tokio::test]
    async fn leaving_during_the_upload_keeps_the_message_and_its_file_in_the_threads_queue() {
        let (mut app, mut rx, root) = uploading(&[200, 200], 0).await;
        app.start_draft("p1");
        until(&mut app, &mut rx, |app| !app.attachments.busy).await;
        assert!(app.queue.is_empty() && app.input.is_empty());
        app.open_thread("t1");
        goes_on_in_order(&mut app, &mut rx, &[]).await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn an_upload_that_fails_while_away_does_not_block_the_queue_on_return() {
        let (mut app, mut rx, root) = uploading(&[500, 200], 0).await;
        app.start_draft("p1");
        until(&mut app, &mut rx, |app| !app.attachments.busy).await;
        app.open_thread("t1");
        goes_on_in_order(&mut app, &mut rx, &[]).await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_refused_message_with_a_file_goes_back_with_the_file() {
        let (mut app, mut rx, root) = uploading(&[200, 200], 1).await;
        until(&mut app, &mut rx, |app| {
            app.notice.as_deref().is_some_and(|n| n.contains("refused"))
        })
        .await;
        goes_on_in_order(&mut app, &mut rx, &[("first", 1)]).await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_message_typed_while_the_queue_is_stopped_does_not_take_the_waiting_ones_file() {
        let (mut app, mut rx, root) = uploading(&[500, 200], 0).await;
        until(&mut app, &mut rx, |app| !app.attachments.busy).await;
        app.input.set("third");
        app.submit();
        assert_eq!(sent(&app), [("third", 0)]);
        session(&mut app, 10, "running");
        session(&mut app, 11, "ready");
        goes_on_in_order(&mut app, &mut rx, &[("third", 0)]).await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn an_upload_from_the_computer_that_was_left_ends_without_touching_the_next_ones() {
        let (mut app, mut rx, root) = uploading(&[500], 0).await;
        let late = rx.recv().await.unwrap();

        // Another computer, whose own waiting message has an upload under way.
        let (port, _) = serve(|_, _| None).await;
        app.handle(Msg::Connected {
            rpc: crate::wire::Rpc::connect(&format!("ws://127.0.0.1:{port}/ws"))
                .await
                .unwrap(),
            config: json!({}),
            server: "other".into(),
            origin: "http://127.0.0.1:1".into(),
            bearer: "b".into(),
            label: String::new(),
            remote: Some(crate::link::Remote {
                environment_id: "e".into(),
                label: "other".into(),
            }),
        });
        app.open_thread("t2");
        app.handle(Msg::Thread {
            id: "t2".into(),
            item: json!({"kind": "snapshot", "snapshot": {"snapshotSequence": 5, "thread": {"id": "t2", "messages": []}}}),
        });
        session(&mut app, 6, "running");
        for text in ["theirs", "next"] {
            app.input.set(text);
            app.submit();
        }
        run(&mut app, &root.join("log.txt").to_string_lossy());
        session(&mut app, 7, "ready");
        assert!(app.attachments.busy);
        let notice = app.notice.clone();

        app.handle(late);
        assert_eq!(app.queue, ["next"]);
        assert!(app.attachments.busy, "their upload is still under way");
        assert!(line(&app).is_some() && !app.queue_held);
        assert_eq!(app.notice, notice);
        std::fs::remove_dir_all(root).unwrap();
    }
}
