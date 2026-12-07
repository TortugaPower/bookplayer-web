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
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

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

/// Abandon the part `id`, if it is still under way.
#[tauri::command]
pub fn cancel_upload(id: String) {
  if let Some(cancel) = in_flight().lock().ok().and_then(|mut p| p.remove(&id)) {
    let _ = cancel.send(());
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
  // No extra headers: the signature covers `host` only. Errors leave out the URL:
  // a presigned URL works as a credential for the user's file.
  // A stalled part fails (and the queue moves on) instead of holding its worker
  // forever: a limit sized to the part at 256 kbit/s, never under 5 minutes.
  let limit = Duration::from_secs((body.len() as u64 / (32 * 1024)).max(300));
  let res = client
    .put(url)
    .timeout(limit)
    .body(body)
    .send()
    .await
    .map_err(|e| e.without_url().to_string())?;
  Ok(res.status().as_u16())
}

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
    // A part already gone: nothing to do, no panic.
    cancel_upload("part-1".into());
  }
}
