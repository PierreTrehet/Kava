//! This WebView2 callback handles File objects from the main document.
//! Wry's OLE drop target remains disabled so the HTML queue can be reordered.
use super::*;
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
        ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler,
};
use windows_core::{Interface, PWSTR};

#[cfg(test)]
#[test]
fn only_local_status_messages_can_hand_over_a_ticket() {
    let ticket = uuid::Uuid::new_v4().to_string();
    let mut request = serde_json::json!({
        "cmd":"drop_status","payload":{"ticket":ticket},
        "__TAURI_INVOKE_KEY__":"example","callback":17,"error":17
    });
    assert_eq!(
        ticket_from_message(&request.to_string(), "example"),
        Some(ticket)
    );
    assert!(ticket_from_message(&request.to_string(), "other").is_none());
    request["cmd"] = "drop_accept".into();
    assert!(ticket_from_message(&request.to_string(), "example").is_none());
    request["cmd"] = "drop_status".into();
    request["payload"]["path"] = "C:/other.mp4".into();
    assert!(ticket_from_message(&request.to_string(), "example").is_none());
    request["payload"] = serde_json::json!({"ticket":"file:///C:/other.mp4"});
    assert!(ticket_from_message(&request.to_string(), "example").is_none());
}

// Wry receives the same WebView2 event first. Use a regular string IPC
// message for the initial status query. Only the second callback below
// has access to the separate, native File objects from the drop.
pub(super) fn install_bridge(webview: &tauri::Webview, origin: &str) {
    let script = format!(
        "({})({}, {})",
        include_str!("bridge.js"),
        serde_json::Value::from(origin),
        serde_json::Value::from(webview.app_handle().invoke_key()),
    );
    let _ = webview.eval(script);
}

fn ticket_from_message(body: &str, key: &str) -> Option<String> {
    if body.len() > 512 {
        return None;
    }
    let message: serde_json::Value = serde_json::from_str(body).ok()?;
    let payload = message.get("payload")?.as_object()?;
    let ticket = payload.get("ticket")?.as_str()?;
    if message["cmd"] != "drop_status"
        || message["__TAURI_INVOKE_KEY__"] != key
        || payload.len() != 1
        || uuid::Uuid::parse_str(ticket).is_err()
    {
        return None;
    }
    Some(ticket.to_owned())
}

fn read(
    args: &ICoreWebView2WebMessageReceivedEventArgs,
    key: &str,
) -> Option<(String, Vec<PathBuf>)> {
    // SAFETY: this runs on the originating WebView UI thread. All returned
    // strings are copied and freed before sending plain paths to the worker.
    unsafe {
        let objects = args
            .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
            .ok()?
            .AdditionalObjects()
            .ok()?;
        let mut count = 0;
        objects.Count(&mut count).ok()?;
        if count == 0 || count as usize > MAX_FILES {
            return None;
        }
        let mut raw = PWSTR::null();
        args.Source(&mut raw).ok()?;
        if !trusted_source(&take_pwstr(raw)) {
            return None;
        }
        let mut json = PWSTR::null();
        args.TryGetWebMessageAsString(&mut json).ok()?;
        let ticket = ticket_from_message(&take_pwstr(json), key)?;
        let mut paths = Vec::new();
        for index in 0..count {
            let file = objects
                .GetValueAtIndex(index)
                .ok()?
                .cast::<ICoreWebView2File>()
                .ok()?;
            let mut value = PWSTR::null();
            file.Path(&mut value).ok()?;
            paths.push(PathBuf::from(take_pwstr(value)));
        }
        Some((ticket, paths))
    }
}

pub(super) fn attach(webview: tauri::Webview) {
    let app = webview.app_handle().clone();
    let _ = webview.with_webview(move |desktop| {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some((ticket, selected)) = args.as_ref().and_then(|a| read(a, app.invoke_key()))
            {
                begin_scan(app.clone(), ticket, selected);
            }
            Ok(())
        }));
        // SAFETY: with_webview supplies a live controller on its UI thread.
        // WebView2 owns the handler until the window is destroyed.
        let mut token = 0;
        let installed = unsafe {
            desktop
                .controller()
                .CoreWebView2()
                .and_then(|view| view.add_WebMessageReceived(&handler, &mut token))
        };
        if installed.is_err() {
            tracing::warn!(target:"kava","WebView2 file drops unavailable");
        }
    });
}
