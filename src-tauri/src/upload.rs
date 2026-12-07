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
use std::io::SeekFrom;
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::oneshot;
use tokio_util::io::ReaderStream;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_http::reqwest;

use crate::media::under;

/// Parts under way, and ids cancelled before their part started. One lock for
/// both: a part starting and its cancel can't miss each other.
#[derive(Default)]
struct Parts {
  /// By id, each with the sender that cancels it.
  in_flight: HashMap<String, oneshot::Sender<()>>,
  /// Cancelled before their part got here (the two calls arrive in either order).
  early: HashSet<String>,
}

fn parts() -> &'static Mutex<Parts> {
  static PARTS: OnceLock<Mutex<Parts>> = OnceLock::new();
  PARTS.get_or_init(Default::default)
}

/// Removes a part from `in_flight` however its upload ends.
struct Registered(String);
impl Drop for Registered {
  fn drop(&mut self) {
    if let Ok(mut parts) = parts().lock() {
      parts.in_flight.remove(&self.0);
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
  {
    let mut parts = parts().lock().map_err(|e| e.to_string())?;
    if parts.early.remove(&id) {
      return Err("cancelled".into());
    }
    parts.in_flight.insert(id.clone(), cancel);
  }
  let _registered = Registered(id);
  tokio::select! {
    result = send_part(app, key, start, end, url) => result,
    _ = cancelled => Err("cancelled".into()),
  }
}

/// Abandon the part `id`: under way, or about to start. A part that already ended
/// leaves an id nobody asks for again, a few bytes.
#[tauri::command]
pub fn cancel_upload(id: String) {
  let Ok(mut parts) = parts().lock() else { return };
  match parts.in_flight.remove(&id) {
    Some(cancel) => {
      let _ = cancel.send(());
    }
    None => {
      parts.early.insert(id);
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
  put_from_file(client()?, &url, &path, start, end).await
}

/// PUT bytes `[start, end)` of the file at `path` to `url`, streamed from the file.
async fn put_from_file(
  client: &reqwest::Client,
  url: &str,
  path: &std::path::Path,
  start: u64,
  end: u64,
) -> Result<u16, String> {
  // The part is read from the file as it goes out, a piece at a time: a few
  // hundred KB held per part, not the whole 64 MB.
  let mut file = tokio::fs::File::open(path)
    .await
    .map_err(|e| e.to_string())?;
  let size = file.metadata().await.map_err(|e| e.to_string())?.len();
  if size < end {
    return Err("file shorter than expected".into());
  }
  file
    .seek(SeekFrom::Start(start))
    .await
    .map_err(|e| e.to_string())?;
  let len = end - start;

  // A part fails only when it stops moving: no bytes taken for STALL. A slow link
  // that keeps sending is never cut off (four parts share it, so each can be slow).
  // Each piece taken marks progress.
  let started = Instant::now();
  let last = Arc::new(AtomicU64::new(0));
  let progress = last.clone();
  let stream = ReaderStream::with_capacity(file.take(len), CHUNK).map(move |piece| {
    progress.store(started.elapsed().as_secs(), Ordering::Relaxed);
    piece
  });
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
      // Saturating: the stream may mark a newer second between the two reads.
      if started.elapsed().as_secs().saturating_sub(last.load(Ordering::Relaxed)) > STALL.as_secs() {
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
    parts().lock().unwrap().in_flight.insert("part-1".into(), tx);
    cancel_upload("part-2".into());
    assert!(rx.try_recv().is_err(), "another id leaves it running");
    cancel_upload("part-1".into());
    assert!(rx.try_recv().is_ok(), "its own id cancels it");
    assert!(!parts().lock().unwrap().in_flight.contains_key("part-1"));
  }

  #[test]
  fn a_cancel_that_arrives_first_is_kept_for_the_part() {
    cancel_upload("part-early".into());
    assert!(parts().lock().unwrap().early.contains("part-early"));
  }

  /// What S3 needs from a streamed part: a Content-Length, not chunked encoding,
  /// and exactly the bytes of the range.
  #[tokio::test]
  async fn streams_the_range_with_its_length() {
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    let dir = std::env::temp_dir().join(format!("bp-upload-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("book");
    let bytes: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &bytes).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
      let (mut socket, _) = listener.accept().await.unwrap();
      let mut received = Vec::new();
      let mut buf = [0u8; 65536];
      loop {
        let n = socket.read(&mut buf).await.unwrap();
        received.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&received);
        if let Some(head_end) = text.find("\r\n\r\n") {
          let head = text[..head_end].to_ascii_lowercase();
          let length: usize = head
            .lines()
            .find_map(|l| l.strip_prefix("content-length:"))
            .map(|v| v.trim().parse().unwrap())
            .unwrap_or(usize::MAX);
          if received.len() >= head_end + 4 + length || n == 0 {
            socket
              .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n")
              .await
              .unwrap();
            return (head, received[head_end + 4..].to_vec());
          }
        }
      }
    });

    let status = put_from_file(
      &reqwest::Client::new(),
      &format!("http://{addr}/part"),
      &path,
      1_000,
      251_000,
    )
    .await
    .unwrap();
    let (head, body) = server.await.unwrap();
    assert_eq!(status, 200);
    assert!(head.contains("content-length: 250000"), "{head}");
    assert!(!head.contains("transfer-encoding"), "{head}");
    assert_eq!(body, bytes[1_000..251_000]);
    std::fs::remove_dir_all(dir).ok();
  }
}
