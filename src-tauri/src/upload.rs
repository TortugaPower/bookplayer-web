//! Upload one part of a stored file to a presigned S3 URL, natively.
//!
//! The HTTP plugin's `fetch` sends a request body to Rust as a JSON array of
//! numbers, one per byte. Upload parts are 64 MB and go four at a time, so a
//! book's upload built and serialised arrays of hundreds of millions of numbers
//! on the page's thread, and the app froze (playback too) while it ran. Here the
//! bytes go from disk to the network without entering the webview.
//!
//! Each part has an id the page chose. `cancel_upload` with that id abandons the
//! part (sign-out, a plan that lost uploads, an upload S3 no longer has), as the
//! page's AbortController did for its own fetch.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_http::reqwest;

use crate::media::under;

/// The parts under way, by id, each with the sender that cancels it.
fn in_flight() -> &'static Mutex<HashMap<String, oneshot::Sender<()>>> {
  static PARTS: OnceLock<Mutex<HashMap<String, oneshot::Sender<()>>>> = OnceLock::new();
  PARTS.get_or_init(Default::default)
}

/// Removes a part from `in_flight` however its upload ends.
struct Registered(String);
impl Drop for Registered {
  fn drop(&mut self) {
    if let Ok(mut parts) = in_flight().lock() {
      parts.remove(&self.0);
    }
  }
}

/// PUT bytes `[start, end)` of the stored file `key` to `url`; the HTTP status,
/// or an error when nothing came back (no network, file unreadable, cancelled).
#[tauri::command]
pub async fn upload_part<R: Runtime>(
  app: AppHandle<R>,
  id: String,
  key: String,
  start: u64,
  end: u64,
  url: String,
) -> Result<u16, String> {
  let (cancel, cancelled) = oneshot::channel();
  // Cancelled before it got here (the two calls can arrive in either order).
  if early_cancels().lock().map_err(|e| e.to_string())?.remove(&id) {
    return Err("cancelled".into());
  }
  in_flight()
    .lock()
    .map_err(|e| e.to_string())?
    .insert(id.clone(), cancel);
  let _registered = Registered(id);
  tokio::select! {
    result = send_part(app, key, start, end, url) => result,
    _ = cancelled => Err("cancelled".into()),
  }
}

/// Ids cancelled before their part started, so it doesn't start.
fn early_cancels() -> &'static Mutex<HashSet<String>> {
  static EARLY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
  EARLY.get_or_init(Default::default)
}

/// Abandon the part `id`: under way, or about to start. A part that already ended
/// leaves an id nobody asks for again, a few bytes.
#[tauri::command]
pub fn cancel_upload(id: String) {
  match in_flight().lock().ok().and_then(|mut p| p.remove(&id)) {
    Some(cancel) => {
      let _ = cancel.send(());
    }
    None => {
      if let Ok(mut early) = early_cancels().lock() {
        early.insert(id);
      }
    }
  }
}

async fn send_part<R: Runtime>(
  app: AppHandle<R>,
  key: String,
  start: u64,
  end: u64,
  url: String,
) -> Result<u16, String> {
  if !url.starts_with("https://") {
    return Err("not an https URL".into());
  }
  if end <= start {
    return Err("empty range".into());
  }
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| e.to_string())?
    .join("processed");
  let path = under(&base, &key).ok_or("not a stored file")?;
  let body = tauri::async_runtime::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    // Never more than the file holds, whatever range was asked for.
    let len = file.metadata()?.len().saturating_sub(start).min(end - start);
    file.seek(SeekFrom::Start(start))?;
    let mut body = Vec::with_capacity(len as usize);
    file.take(end - start).read_to_end(&mut body)?;
    Ok(body)
  })
  .await
  .map_err(|e| e.to_string())?
  .map_err(|e| e.to_string())?;
  if body.len() as u64 != end - start {
    return Err("file shorter than expected".into());
  }
  let client = client()?;
  let len = body.len();

  // A part fails only when it stops moving: no bytes taken for STALL. A slow link
  // that keeps sending is never cut off (four parts share it, so each can be slow).
  // The body goes out in small chunks, each one taken marking progress.
  let started = Instant::now();
  let last = Arc::new(AtomicU64::new(0));
  let progress = last.clone();
  let chunks: Vec<Vec<u8>> = body.chunks(CHUNK).map(<[u8]>::to_vec).collect();
  drop(body);
  let stream = futures_util::stream::iter(chunks.into_iter().map(move |chunk| {
    progress.store(started.elapsed().as_secs(), Ordering::Relaxed);
    Ok::<_, std::io::Error>(chunk)
  }));
  // No extra headers but the length: the signature covers `host` only, and S3 needs
  // the length of a streamed body. Errors leave out the URL: a presigned URL works
  // as a credential for the user's file.
  let send = client
    .put(url)
    .header(reqwest::header::CONTENT_LENGTH, len)
    .body(reqwest::Body::wrap_stream(stream))
    .send();
  let stalled = async {
    loop {
      tokio::time::sleep(Duration::from_secs(15)).await;
      if started.elapsed().as_secs() - last.load(Ordering::Relaxed) > STALL.as_secs() {
        return;
      }
    }
  };
  tokio::select! {
    res = send => Ok(res.map_err(|e| e.without_url().to_string())?.status().as_u16()),
    _ = stalled => Err("stalled".into()),
  }
}

/// How long a part may take no bytes before it fails. Generous: the system's send
/// buffer can hold a few MB, which a slow link takes minutes to drain.
const STALL: Duration = Duration::from_secs(600);
/// The size of each piece of the body handed to the connection.
const CHUNK: usize = 64 * 1024;

/// One client for every part, so they share connections to S3.
fn client() -> Result<&'static reqwest::Client, String> {
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  if let Some(c) = CLIENT.get() {
    return Ok(c);
  }
  let built = reqwest::Client::builder()
    // A presigned PUT never redirects; not following keeps the body on the https URL.
    .redirect(reqwest::redirect::Policy::none())
    // A dead connection is found by keepalive. No read timeout: reqwest's spans
    // sending the whole body, which on a slow link takes minutes.
    .connect_timeout(Duration::from_secs(30))
    .tcp_keepalive(Duration::from_secs(30))
    .build()
    .map_err(|e| e.without_url().to_string())?;
  Ok(CLIENT.get_or_init(|| built))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn cancel_reaches_the_part_by_id_only() {
    let (tx, mut rx) = oneshot::channel();
    in_flight().lock().unwrap().insert("part-1".into(), tx);
    cancel_upload("part-2".into());
    assert!(rx.try_recv().is_err(), "another id leaves it running");
    cancel_upload("part-1".into());
    assert!(rx.try_recv().is_ok(), "its own id cancels it");
    assert!(!in_flight().lock().unwrap().contains_key("part-1"));
  }

  #[test]
  fn a_cancel_that_arrives_first_is_kept_for_the_part() {
    cancel_upload("part-early".into());
    assert!(early_cancels().lock().unwrap().contains("part-early"));
  }
}
