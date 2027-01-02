use tauri::Manager;

mod download;
mod media;
mod upload;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let mut builder = tauri::Builder::default();

  // Desktop sign-in returns through a `bookplayer://` link. On Windows and Linux
  // the OS starts a second process for it; single-instance hands the link to the
  // running app (its deep-link feature forwards it) and brings the window forward.
  #[cfg(desktop)]
  {
    builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
      if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
      }
    }));
  }

  builder
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_opener::init())
    // API, presigned uploads and RevenueCat go out natively, so no server has to allow the app's origin.
    // Only our file storage does: the player asks for cloud books from the page.
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_sql::Builder::default().build())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
    // Stored audio and video for the player, typed by name (see media.rs).
    .register_asynchronous_uri_scheme_protocol("media", media::handle)
    .invoke_handler(tauri::generate_handler![
      installed_from_store,
      download::download_to_store,
      upload::upload_part,
      upload::cancel_upload
    ])
    .setup(|app| {
      // macOS registers the scheme from the bundle; Windows and Linux register at runtime.
      // A Microsoft Store install declares it in its package manifest instead.
      #[cfg(any(windows, target_os = "linux"))]
      if !installed_from_store() {
        use tauri_plugin_deep_link::DeepLinkExt;
        app.deep_link().register_all()?;
      }
      // Updates: the app checks a signed manifest (plugins.updater in tauri.conf.json),
      // and process relaunches it once the user agrees to install. The Microsoft Store
      // updates its own installs, so those never load the updater.
      #[cfg(desktop)]
      {
        if !installed_from_store() {
          app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
        }
        app.handle().plugin(tauri_plugin_process::init())?;
      }
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

/// Whether this copy runs from a Microsoft Store (MSIX) package. The same exe ships in
/// the NSIS installer, where Windows reports no package.
#[tauri::command]
fn installed_from_store() -> bool {
  #[cfg(windows)]
  {
    use windows_sys::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    let mut len = 0u32;
    // Asking for the name's length: a packaged process answers that the buffer is too
    // small, an unpackaged one that it has no package.
    let err = unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) };
    err != APPMODEL_ERROR_NO_PACKAGE
  }
  #[cfg(not(windows))]
  false
}
