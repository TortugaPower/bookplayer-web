//! Download a file straight into the store, natively.
//!
//! Through the HTTP plugin, every chunk of a download crossed into the page and
//! back out to be written: a 1 GB book from a media server was 2 GB of traffic
//! through the page's thread. Here the bytes go from the network to disk.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;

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
  let path = under(&base, &key).ok_or("not a stored file")?;

  let mut request = reqwest::Client::new().get(&url);
  for (name, value) in &headers {
    request = request.header(name, value);
  }
  let mut res = request.send().await.map_err(|e| e.to_string())?;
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
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  let mut file = File::create(&path).map_err(|e| e.to_string())?;
  let mut head = Vec::with_capacity(4);
  let mut written = 0u64;
  let result: Result<(), String> = async {
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
      if head.len() < 4 {
        let take = (4 - head.len()).min(chunk.len());
        head.extend_from_slice(&chunk[..take]);
      }
      file.write_all(&chunk).map_err(|e| e.to_string())?;
      written += chunk.len() as u64;
    }
    file.flush().map_err(|e| e.to_string())
  }
  .await;
  if let Err(e) = result {
    drop(file);
    let _ = fs::remove_file(&path);
    return Err(e);
  }
  Ok(Downloaded {
    status,
    content_type,
    head,
    written,
  })
}
