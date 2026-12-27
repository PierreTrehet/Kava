//! Instagram's signed artwork URLs stay in Kava. A valid ticket can only
//! request the corresponding image, never an arbitrary URL or a media stream.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{sync::LazyLock, time::Duration};
use url::Url;

const LIMIT: usize = 512 * 1024;

pub(super) fn instagram_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?;
    if raw.len() > 8192
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !(host.ends_with(".cdninstagram.com") || host.ends_with(".fbcdn.net"))
        || !matches!(
            url.path().rsplit('.').next(),
            Some("jpg" | "jpeg" | "webp" | "png")
        )
    {
        return None;
    }
    Some(url)
}

fn encode(bytes: &[u8]) -> Option<String> {
    if bytes.len() > LIMIT {
        return None;
    }
    let kind = match bytes {
        [0xff, 0xd8, 0xff, ..] => "jpeg",
        _ if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
        _ if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") => "webp",
        _ => return None,
    };
    Some(format!(
        "data:image/{kind};base64,{}",
        STANDARD.encode(bytes)
    ))
}

pub(super) async fn fetch(url: Url) -> Option<String> {
    static CLIENT: LazyLock<Option<reqwest::Client>> = LazyLock::new(|| {
        reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(6))
            .build()
            .ok()
    });
    let mut response = CLIENT.as_ref()?.get(url).send().await.ok()?;
    if !response.status().is_success()
        || response.content_length().is_some_and(|n| n > LIMIT as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > LIMIT {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    encode(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allow_instagram_images_and_return_bounded_raster_data() {
        assert!(instagram_url("https://scontent.cdninstagram.com/abc.jpg?sig=private").is_some());
        assert!(instagram_url("https://scontent.fbcdn.net/test.webp").is_some());
        for raw in [
            "https://user:pw@scontent.cdninstagram.com/abc.jpg",
            "https://scontent.cdninstagram.com:8443/abc.jpg",
            "https://scontent.fbcdn.net.example.org/abc.jpg",
            "https://scontent.cdninstagram.com/abc.mp4?cover=test.jpg",
            "http://scontent.cdninstagram.com/abc.jpg",
            "https://127.0.0.1/abc.jpg",
        ] {
            assert!(instagram_url(raw).is_none());
        }
        assert!(encode(b"<svg></svg>").is_none());
        assert!(encode(&vec![0xff; LIMIT + 1]).is_none());
        assert!(encode(include_bytes!("../../icons/32x32.png"))
            .unwrap()
            .starts_with("data:image/png;base64,"));
    }
}
