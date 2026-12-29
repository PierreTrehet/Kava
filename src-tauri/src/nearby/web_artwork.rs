//! A granted bookmark can have a remote thumbnail rather than a local file.
//! The phone gets a short-lived right to the picture, never its address.
use std::time::Duration;
use url::Url;

use super::protocol::CHUNK;

pub(super) fn source(page: &str, picture: Option<&str>) -> Option<Url> {
    // Both ends already use this small thumbnail for individual YouTube pages.
    // Discard tracking and resizing parameters from the extractor's artwork.
    if let Some(id) = page.strip_prefix("https://www.youtube.com/watch?v=") {
        if id.len() == 11
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Url::parse(&format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")).ok();
        }
    }
    let picture = picture.filter(|s| s.len() <= 2048 && s.starts_with("https://") && *s != page)?;
    let site = Url::parse(page).ok()?;
    let address = Url::parse(picture).ok()?;
    if address.port().is_some()
        || !address.username().is_empty()
        || address.password().is_some()
        || address.fragment().is_some()
        || crate::online::sensitive_url(&address)
    {
        return None;
    }
    let same_site = site.domain()? == address.domain()?;
    let twitter = matches!(
        site.domain()?,
        "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com"
    ) && address.domain()? == "pbs.twimg.com";
    if !same_site && !twitter {
        return None;
    }
    let image = |ext: &str| {
        matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "webp"
        )
    };
    let format = address
        .path()
        .rsplit_once('.')
        .is_some_and(|(_, ext)| image(ext))
        || twitter
            && address
                .query_pairs()
                .any(|(key, value)| key == "format" && image(&value));
    format.then_some(address)
}

// The route already checks the pairing and limits concurrent poster jobs.
// No redirects, credentials, cookies or unrestricted reads of a page or movie.
pub(super) async fn fetch(url: Url) -> Option<Vec<u8>> {
    tokio::time::timeout(Duration::from_secs(8), async {
        let mut response = crate::online::public_client(&url)
            .await
            .ok()?
            .get(url)
            .send()
            .await
            .ok()?;
        if !response.status().is_success()
            || response.content_length().is_some_and(|n| n > CHUNK as u64)
        {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > CHUNK {
                return None;
            }
            bytes.extend_from_slice(&chunk);
            if bytes.len() >= 12 && !raster(&bytes) {
                return None;
            }
        }
        raster(&bytes).then_some(bytes)
    })
    .await
    .ok()?
}

pub(super) fn raster(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xff, 0xd8, 0xff])
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_stream_artwork_is_bound_to_a_public_page() {
        let youtube = "https://www.youtube.com/watch?v=KavaVideo01";
        assert_eq!(
            source(youtube, None).unwrap().as_str(),
            "https://i.ytimg.com/vi/KavaVideo01/hqdefault.jpg"
        );
        let page = "https://example.org/watch";
        for reject in [
            "https://elsewhere.org/a.jpg",
            "https://example.org/a.jpg?token=secret",
            "https://example.org/clip.mp4",
            "http://example.org/a.jpg",
            "https://me@example.org/x.jpg",
            "https://example.org:9000/a.png",
            "file:///local.png",
            "https://127.0.0.1/image.jpg",
        ] {
            assert!(source(page, Some(reject)).is_none());
        }
        assert!(source(page, Some("https://example.org/poster.jpg")).is_some());
        assert!(source(
            "https://x.com/person/status/123",
            Some("https://pbs.twimg.com/media/ABC?format=jpg&name=small")
        )
        .is_some());
        assert!(!raster(b"<svg></svg>"));
        assert!(!raster(b"RIFF1234WAVE"));
        assert!(raster(b"RIFF1234WEBP"));
    }
}
