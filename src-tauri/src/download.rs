//! Download a file straight into the store, natively.
//!
//! Through the HTTP plugin, every chunk of a download crossed into the page and
//! back out to be written: a 1 GB book from a media server was 2 GB of traffic
//! through the page's thread. Here the bytes go from the network to disk.

use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

use tokio::io::AsyncWriteExt;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_http::reqwest;

use crate::media::under;

#[derive(Serialize)]
pub struct Downloaded {
  /// The server's status. Nothing is written unless it is 2xx.
  status: u16,
  content_type: Option<String>,
  /// The first bytes written, so the page can tell a zip from audio.
  head: Vec<u8>,
  written: u64,
}

/// GET `url` with `headers` into the stored file `key`. Nothing is written for a
/// refusal or a zip (by its type); a failure partway leaves nothing behind.
#[tauri::command]
pub async fn download_to_store<R: Runtime>(
  app: AppHandle<R>,
  url: String,
  headers: HashMap<String, String>,
  key: String,
) -> Result<Downloaded, String> {
  // Media servers on the home network are often plain http.
  if !(url.starts_with("https://") || url.starts_with("http://")) {
    return Err("not an http(s) URL".into());
  }
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| e.to_string())?
    .join("processed");
  // Downloads land under `downloads/` only, never over a book's own file.
  if !key.starts_with("downloads/") {
    return Err("not a download key".into());
  }
  let path = under(&base, &key).ok_or("not a stored file")?;
  download_into(client()?, &url, &headers, &path).await
}

/// GET `url` into the file at `path`; see `download_to_store`.
async fn download_into(
  client: &reqwest::Client,
  url: &str,
  headers: &HashMap<String, String>,
  path: &std::path::Path,
) -> Result<Downloaded, String> {
  let mut request = client.get(url);
  for (name, value) in headers {
    request = request.header(name, value);
  }
  // Errors leave out the URL: a server's link can carry its token.
  // A server that never answers fails too, not only one that stops sending.
  let mut res = tokio::time::timeout(STALL, request.send())
    .await
    .map_err(|_| "stalled".to_string())?
    .map_err(|e| e.without_url().to_string())?;
  let status = res.status().as_u16();
  let content_type = res
    .headers()
    .get(reqwest::header::CONTENT_TYPE)
    .and_then(|v| v.to_str().ok())
    .map(str::to_owned);
  let zip = content_type
    .as_deref()
    .is_some_and(|t| t.to_ascii_lowercase().contains("zip"));
  if !res.status().is_success() || zip {
    return Ok(Downloaded {
      status,
      content_type,
      head: Vec::new(),
      written: 0,
    });
  }

  if let Some(dir) = path.parent() {
    tokio::fs::create_dir_all(dir).await.map_err(io)?;
  }
  // Written without blocking the runtime's threads, which other commands share.
  let mut file = tokio::fs::File::create(path).await.map_err(io)?;
  let mut head = Vec::with_capacity(4);
  let mut written = 0u64;
  let result: Result<(), String> = async {
    loop {
      // A server that stops sending (Wi-Fi gone, the server asleep) fails the
      // download instead of holding it, and the import, forever.
      let chunk = tokio::time::timeout(STALL, res.chunk())
        .await
        .map_err(|_| "stalled".to_string())?
        .map_err(|e| e.without_url().to_string())?;
      let Some(chunk) = chunk else { break };
      if head.len() < 4 {
        let take = (4 - head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..take]);
      }
      file.write_all(&chunk).await.map_err(io)?;
      written += chunk.len() as u64;
    }
    file.flush().await.map_err(io)
  }
  .await;
  if let Err(e) = result {
    drop(file);
    let _ = tokio::fs::remove_file(path).await;
    return Err(e);
  }
  Ok(Downloaded {
    status,
    content_type,
    head,
    written,
  })
}

/// A failure on this device (disk full, a write refused), told apart from the
/// network's by its `io: ` prefix.
fn io(e: std::io::Error) -> String {
  format!("io: {e}")
}

/// How long a download may receive nothing before it fails.
const STALL: Duration = Duration::from_secs(120);

/// One client for every download, so a book's files share connections.
fn client() -> Result<&'static reqwest::Client, String> {
  static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
  if let Some(c) = CLIENT.get() {
    return Ok(c);
  }
  let built = reqwest::Client::builder()
    .connect_timeout(Duration::from_secs(30))
    .tcp_keepalive(Duration::from_secs(30))
    .build()
    .map_err(|e| e.without_url().to_string())?;
  Ok(CLIENT.get_or_init(|| built))
}

#[cfg(test)]
mod tests {
  use super::*;
  use tokio::io::{AsyncReadExt, AsyncWriteExt};
  use tokio::net::TcpListener;

  /// A one-request server answering `status` with `body`; returns its URL and the
  /// request head it received.
  async fn serve(status: &'static str, body: Vec<u8>) -> (String, tokio::task::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/file", listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
      let (mut socket, _) = listener.accept().await.unwrap();
      let mut buf = vec![0u8; 8192];
      let n = socket.read(&mut buf).await.unwrap();
      let head = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
      let reply = format!(
        "HTTP/1.1 {status}\r\ncontent-type: audio/mpeg\r\ncontent-length: {}\r\n\r\n",
        body.len()
      );
      socket.write_all(reply.as_bytes()).await.unwrap();
      socket.write_all(&body).await.unwrap();
      head
    });
    (url, task)
  }

  fn temp(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("bp-download-{}-{name}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("downloads").join("file")
  }

  #[tokio::test]
  async fn writes_the_answer_with_the_server_headers() {
    let body: Vec<u8> = (0..200_000u32).map(|i| (i % 253) as u8).collect();
    let (url, server) = serve("200 OK", body.clone()).await;
    let path = temp("ok");
    let headers = HashMap::from([("Authorization".to_string(), "Bearer t".to_string())]);
    let got = download_into(&reqwest::Client::new(), &url, &headers, &path).await.unwrap();
    assert_eq!(got.status, 200);
    assert_eq!(got.written, body.len() as u64);
    assert_eq!(got.head, body[..4]);
    assert_eq!(std::fs::read(&path).unwrap(), body);
    assert!(server.await.unwrap().contains("authorization: bearer t"));
  }

  #[tokio::test]
  async fn writes_nothing_for_a_refusal() {
    let (url, _server) = serve("403 Forbidden", b"no".to_vec()).await;
    let path = temp("refused");
    let got = download_into(&reqwest::Client::new(), &url, &HashMap::new(), &path)
      .await
      .unwrap();
    assert_eq!(got.status, 403);
    assert_eq!(got.written, 0);
    assert!(!path.exists());
  }
}
