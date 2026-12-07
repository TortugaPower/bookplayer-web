//! `media://` serves stored audio and video files to the player, with Range support.
//!
//! Tauri's asset protocol guesses a file's type from its first bytes: an MP4 whose
//! brand is "M4A " comes out as `audio/m4a`, and one branded "M4B " as `text/html`.
//! WebKit (the macOS webview) refuses to play either. The web app knows the file's
//! name, so it passes the type it wants (`?type=audio/mp4`), and this serves it so.
//!
//! Only files under `<AppData>/processed/` are served: the path is relative to it
//! and may not climb out.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};

use percent_encoding::percent_decode_str;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext};

/// The most one answer carries: the player asks again for the rest. Except a
/// closed range (`bytes=a-b`) of up to MAX_EXACT, answered whole: WebKit takes a
/// shorter answer to one as all there is, so an M4B's index (8.9 MB for a 14-hour
/// book) read from the end of the file came out cut short and the audio track was
/// dropped. Longer closed ranges (the whole file, after a seek) are the player
/// streaming, where pieces are fine and reading hundreds of MB at once is not.
const MAX_CHUNK: u64 = 4 * 1024 * 1024;
const MAX_EXACT: u64 = 64 * 1024 * 1024;

pub fn handle<R: Runtime>(
  ctx: UriSchemeContext<'_, R>,
  request: Request<Vec<u8>>,
  responder: tauri::UriSchemeResponder,
) {
  let base = ctx
    .app_handle()
    .path()
    .app_data_dir()
    .map(|dir| dir.join("processed"));
  tauri::async_runtime::spawn_blocking(move || {
    let response = match base {
      Ok(base) => serve(&base, &request).unwrap_or_else(empty),
      Err(_) => empty(StatusCode::INTERNAL_SERVER_ERROR),
    };
    responder.respond(response);
  });
}

fn empty(status: StatusCode) -> Response<Vec<u8>> {
  Response::builder().status(status).body(Vec::new()).unwrap()
}

fn serve(base: &Path, request: &Request<Vec<u8>>) -> Result<Response<Vec<u8>>, StatusCode> {
  let uri = request.uri();
  let path = stored_path(base, uri.path()).ok_or(StatusCode::FORBIDDEN)?;
  let mut file = File::open(&path).map_err(|_| StatusCode::NOT_FOUND)?;
  let size = file
    .metadata()
    .map_err(|_| StatusCode::NOT_FOUND)?
    .len();

  let range = request
    .headers()
    .get(header::RANGE)
    .and_then(|v| v.to_str().ok())
    .map(|v| parse_range(v, size));
  // No Range header: the start of the file, as a range, so a large file is never read whole.
  let (start, end, open) = match range {
    Some(Some(r)) => r,
    Some(None) => {
      return Response::builder()
        .status(StatusCode::RANGE_NOT_SATISFIABLE)
        .header(header::CONTENT_RANGE, format!("bytes */{size}"))
        .body(Vec::new())
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
    }
    None if size == 0 => (0, 0, true),
    None => (0, size - 1, true),
  };
  let whole = !open && end - start < MAX_EXACT;
  let end = if whole {
    end
  } else {
    end.min(start.saturating_add(MAX_CHUNK - 1))
  };

  let mut body = Vec::new();
  if size > 0 {
    file
      .seek(SeekFrom::Start(start))
      .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    file
      .take(end - start + 1)
      .read_to_end(&mut body)
      .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    // The file shrank since its size was read (rewritten while playing): nothing to send.
    if body.is_empty() {
      return Err(StatusCode::INTERNAL_SERVER_ERROR);
    }
  }

  let content_type = media_type(uri.query()).unwrap_or_else(|| {
    // Asked without a type: guess from the bytes, as the asset protocol did.
    tauri::utils::mime_type::MimeType::parse(&body, uri.path())
  });
  let mut builder = Response::builder()
    .header(header::CONTENT_TYPE, content_type)
    .header(header::ACCEPT_RANGES, "bytes")
    .header(header::CONTENT_LENGTH, body.len().to_string())
    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
    // The page is another origin: without this the player can't read the file's size,
    // and can't reach an index at the end of the file (most M4Bs keep it there).
    .header(
      header::ACCESS_CONTROL_EXPOSE_HEADERS,
      "content-range, content-length, accept-ranges",
    );
  builder = if size == 0 {
    builder.status(StatusCode::OK)
  } else {
    builder
      .status(StatusCode::PARTIAL_CONTENT)
      .header(
        header::CONTENT_RANGE,
        format!("bytes {start}-{}/{size}", start + body.len() as u64 - 1),
      )
  };
  builder
    .body(body)
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

/// The file a request names, under `base`, or None when it would leave it.
fn stored_path(base: &Path, uri_path: &str) -> Option<PathBuf> {
  let relative = percent_decode_str(uri_path.trim_start_matches('/'))
    .decode_utf8()
    .ok()?;
  under(base, &relative)
}

/// `relative` (a stored file's key) under `base`, or None when it would leave it.
pub(crate) fn under(base: &Path, relative: &str) -> Option<PathBuf> {
  let relative = Path::new(relative);
  if relative.as_os_str().is_empty()
    || !relative.components().all(|c| matches!(c, Component::Normal(_)))
  {
    return None;
  }
  Some(base.join(relative))
}

/// `?type=audio/mp4`, when it names an audio or video type.
fn media_type(query: Option<&str>) -> Option<String> {
  let value = query?.split('&').find_map(|pair| pair.strip_prefix("type="))?;
  let value = percent_decode_str(value).decode_utf8().ok()?;
  let ok = (value.starts_with("audio/") || value.starts_with("video/"))
    && value
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || "/.+-".contains(c));
  ok.then(|| value.into_owned())
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n` as an inclusive range within `size`,
/// and whether it was open-ended (`bytes=a-`). None when it can't be satisfied.
fn parse_range(value: &str, size: u64) -> Option<(u64, u64, bool)> {
  let spec = value.trim().strip_prefix("bytes=")?;
  // Several ranges: the first only, which a 206 for one range answers correctly.
  let spec = spec.split(',').next()?.trim();
  let (a, b) = spec.split_once('-')?;
  if size == 0 {
    return None;
  }
  let last = size - 1;
  if a.is_empty() {
    let n: u64 = b.parse().ok()?;
    if n == 0 {
      return None;
    }
    return Some((size.saturating_sub(n), last, false));
  }
  let start: u64 = a.parse().ok()?;
  if start > last {
    return None;
  }
  let end = if b.is_empty() {
    last
  } else {
    b.parse::<u64>().ok()?.min(last)
  };
  (end >= start).then_some((start, end, b.is_empty()))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn ranges() {
    assert_eq!(parse_range("bytes=0-1", 100), Some((0, 1, false)));
    assert_eq!(parse_range("bytes=10-", 100), Some((10, 99, true)));
    assert_eq!(parse_range("bytes=-10", 100), Some((90, 99, false)));
    assert_eq!(parse_range("bytes=50-500", 100), Some((50, 99, false)));
    assert_eq!(parse_range("bytes=100-", 100), None);
    assert_eq!(parse_range("bytes=5-2", 100), None);
    assert_eq!(parse_range("items=0-1", 100), None);
  }

  #[test]
  fn paths_stay_inside() {
    let base = Path::new("/data/processed");
    assert_eq!(
      stored_path(base, "/Books/My%20Book.m4b"),
      Some(base.join("Books/My Book.m4b"))
    );
    assert_eq!(stored_path(base, "/..%2Fsecret"), None);
    assert_eq!(stored_path(base, "/a/../../b"), None);
    assert_eq!(stored_path(base, "/%2Fetc%2Fpasswd"), None);
    assert_eq!(stored_path(base, "/"), None);
  }

  #[test]
  fn types() {
    assert_eq!(media_type(Some("type=audio%2Fmp4")), Some("audio/mp4".into()));
    assert_eq!(media_type(Some("x=1&type=video/mp4")), Some("video/mp4".into()));
    assert_eq!(media_type(Some("type=text%2Fhtml")), None);
    assert_eq!(media_type(Some("type=audio%2Fmp4%0d%0aX:1")), None);
    assert_eq!(media_type(None), None);
  }
}
