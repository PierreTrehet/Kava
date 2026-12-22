//! A local capability check plus one public, fixed status document.
//! No media URL, user identifier or local history is sent to the publisher.
use super::{fetch_text, github_client};
use crate::{
    media::{binary_path, BinaryKind},
    process::bounded_output,
};
use serde::Serialize;
use std::{process::Command, time::Duration};
use tauri::AppHandle;

const STATUS: &str = "https://raw.githubusercontent.com/yt-dlp/yt-dlp/master/supportedsites.md";

#[derive(Default, Serialize)]
pub struct PlatformReport {
    // None means this particular check failed. An empty incident list means
    // the document was checked and didn't report any broken extractors.
    installed: Option<Vec<String>>,
    incidents: Option<Vec<String>>,
    recognition: Option<Recognition>,
}

// Always use --list-extractors, never --simulate, for these synthetic
// inputs. yt-dlp reports which handlers accept each string and exits before
// any URL can be opened. Null entries are embedded players with no URL pattern.
type Cases = std::collections::BTreeMap<String, Option<String>>;
const CASES: &str = include_str!("platform-cases.json");
const MAX_LIST: usize = 1024 * 1024;

#[derive(Default, Serialize)]
pub struct Recognition {
    matched: usize,
    embedded: usize,
    unmatched: Vec<String>,
}

fn local_list(bytes: &[u8], cases: &Cases) -> Option<(Vec<String>, Recognition)> {
    if bytes.len() > MAX_LIST {
        return None;
    }
    let mut installed = Vec::new();
    let mut matched = std::collections::HashSet::new();
    let mut current: Option<(&String, &Option<String>)> = None;
    for row in bytes.split(|b| *b == b'\n') {
        // Some Windows builds still use ANSI on redirected stdout (español).
        let raw = String::from_utf8(row.to_vec())
            .unwrap_or_else(|_| row.iter().map(|b| char::from(*b)).collect());
        let line = raw.trim_end();
        if let Some(sample) = line.strip_prefix("  ") {
            if let Some((id, Some(expected))) = current {
                if expected == sample {
                    matched.insert(id);
                }
            }
            continue;
        }
        current = None;
        if line.is_empty() || line.len() >= 160 || line.contains(char::is_control) {
            continue;
        }
        let entry = line.to_lowercase();
        let name = entry.strip_suffix(" (currently broken)").unwrap_or(&entry);
        current = cases.get_key_value(name);
        installed.push(entry);
    }
    if installed.len() <= 500
        || !installed.iter().any(|s| s == "generic")
        || !installed
            .iter()
            .any(|s| s.split_whitespace().next() == Some("youtube"))
    {
        return None;
    }
    // A batch may list the generic handler twice. Report unique entries.
    installed.sort_unstable();
    installed.dedup();
    let present: std::collections::HashSet<_> = installed
        .iter()
        .map(|s| s.strip_suffix(" (currently broken)").unwrap_or(s))
        .collect();
    let mut recognition = Recognition {
        matched: matched.len(),
        ..Default::default()
    };
    for (id, example) in cases {
        if !present.contains(id.as_str()) {
            continue;
        }
        if example.is_none() {
            recognition.embedded += 1;
        } else if !matched.contains(id) {
            recognition.unmatched.push(id.clone());
        }
    }
    // Unexpected CLI output is a failed check, never thousands of false alerts.
    if cases.len() > 500 && recognition.matched < 500 {
        return None;
    }
    Some((installed, recognition))
}

async fn inspect_with(path: &std::path::Path) -> Option<(Vec<String>, Recognition)> {
    let cases: Cases = serde_json::from_str(CASES).ok()?;
    let mut file = tempfile::NamedTempFile::new().ok()?;
    {
        use std::io::Write;
        let mut writer = std::io::BufWriter::new(file.as_file_mut());
        for value in cases.values().flatten() {
            if value.is_empty() || value.len() > 255 || value.contains(char::is_control) {
                return None;
            }
            writeln!(writer, "{value}").ok()?;
        }
        writer.flush().ok()?;
    }
    let batch = file.into_temp_path();
    let mut cmd = Command::new(path);
    cmd.args([
        "--ignore-config",
        "--no-plugin-dirs",
        "--no-cache-dir",
        "--encoding",
        "utf-8",
        "--list-extractors",
        "--batch-file",
    ])
    .arg(&batch);
    let output = bounded_output(cmd, 30, MAX_LIST).await.ok()?;
    if !output.status.success() {
        return None;
    }
    local_list(&output.stdout, &cases)
}

fn publisher_incidents(text: &str) -> Option<Vec<String>> {
    let mut count = 0;
    let mut youtube = false;
    let mut incidents = Vec::new();
    for line in text.lines() {
        let Some((id, description)) = line
            .trim_start()
            .strip_prefix("- **")
            .and_then(|text| text.split_once("**"))
        else {
            continue;
        };
        if id.is_empty() || id.len() > 135 || id.contains(char::is_control) {
            continue;
        }
        count += 1;
        if id.eq_ignore_ascii_case("youtube") {
            youtube = true;
        }
        if description
            .to_ascii_lowercase()
            .contains("**currently broken**")
        {
            incidents.push(id.to_lowercase());
        }
    }
    (count > 500 && youtube).then_some(incidents)
}

async fn installed(app: &AppHandle) -> Option<(Vec<String>, Recognition)> {
    let path = binary_path(app, BinaryKind::YtDlp)?;
    inspect_with(&path).await
}

async fn published() -> Option<Vec<String>> {
    let client = github_client().ok()?;
    let body = tokio::time::timeout(Duration::from_secs(8), fetch_text(&client, STATUS))
        .await
        .ok()?
        .ok()?;
    publisher_incidents(&body)
}

pub async fn check(app: &AppHandle, remote: bool) -> PlatformReport {
    static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let Ok(_permit) = GATE.try_acquire() else {
        return PlatformReport::default();
    };
    let (engine, incidents) = tokio::join!(installed(app), async {
        if remote {
            published().await
        } else {
            None
        }
    });
    let (installed, recognition) = engine.unzip();
    PlatformReport {
        installed,
        incidents,
        recognition,
    }
}

// One invocation for the three fixed public samples used in the media tests.
// Return only the extractor names. A missing format can mean a private post,
// offline network or sign-in requirement, so it never implies an outage.
const PROBES: [&str; 3] = [
    "https://www.youtube.com/watch?v=b1M7sm3fKR4",
    "https://x.com/USGSVolcanoes/status/1600252502217211904",
    "https://www.instagram.com/p/C6uUxusvGfe/",
];

fn successes(output: &[u8]) -> Vec<&'static str> {
    let mut passed = Vec::new();
    for line in String::from_utf8_lossy(output).lines() {
        let Some((name, format)) = line.trim().split_once(':') else {
            continue;
        };
        let id = match name {
            "Youtube" => "youtube",
            "Twitter" => "twitter",
            "Instagram" => "instagram",
            _ => continue,
        };
        if !matches!(format.trim(), "" | "NA" | "None") && !passed.contains(&id) {
            passed.push(id);
        }
    }
    passed
}

async fn probe_with(path: &std::path::Path) -> Option<Vec<&'static str>> {
    let mut cmd = Command::new(path);
    cmd.args([
        "--ignore-config",
        "--no-plugin-dirs",
        "--no-cache-dir",
        "--encoding",
        "utf-8",
        "--no-warnings",
        "--socket-timeout",
        "6",
        "--retries",
        "0",
        "--extractor-retries",
        "0",
        "--simulate",
        "--skip-download",
        "--no-playlist",
        "--ignore-errors",
        "--print",
        "%(extractor_key)s:%(format_id)s",
        "--",
    ])
    .args(PROBES);
    // Individual errors set a nonzero exit status even when other probes succeeded.
    let output = bounded_output(cmd, 26, 8 * 1024).await.ok()?;
    Some(successes(&output.stdout))
}

pub async fn probes(app: &AppHandle) -> Option<Vec<&'static str>> {
    static GATE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = GATE.try_acquire().ok()?;
    let path = binary_path(app, BinaryKind::YtDlp)?;
    probe_with(&path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_cases_cover_the_entire_directory_without_opening_any_url() {
        let cases: Cases = serde_json::from_str(CASES).unwrap();
        let services: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/data/platform-identities.json"))
                .unwrap();
        let records = services.as_object().unwrap();
        let mut ids = std::collections::BTreeSet::new();
        for record in records.values() {
            let variants = record[2].as_array().unwrap();
            assert!(!variants.is_empty());
            for variant in variants {
                assert!(ids.insert(variant.as_str().unwrap()));
            }
        }
        assert_eq!(
            cases
                .keys()
                .map(String::as_str)
                .collect::<std::collections::BTreeSet<_>>(),
            ids
        );
        assert_eq!(records.len(), 1031);
        assert_eq!(cases.values().flatten().count(), 1732);
        assert!(cases.values().flatten().all(|s| s.is_ascii()
            && !s.contains(char::is_control)
            && !s.starts_with(['#', ';', '-'])
            && s.len() <= 255));
    }

    #[test]
    fn only_a_sample_reported_by_its_expected_extractor_counts() {
        let cases: Cases = serde_json::from_str(
            r#"{"youtube":"sampleA","twitter":"sampleB","embed":null,"absent":"missing"}"#,
        )
        .unwrap();
        let mut input = "site\n".repeat(501);
        input.push_str("generic\n  sampleB\nYouTube\n  sampleA\n  sampleA\nTwitter (CURRENTLY BROKEN)\n  sampleA\nEmbed\n");
        let (list, r) = local_list(input.as_bytes(), &cases).unwrap();
        assert_eq!(r.matched, 1);
        assert_eq!(r.embedded, 1);
        assert_eq!(r.unmatched, ["twitter"]);
        assert!(list.iter().all(|s| !s.contains("sample")));
        assert!(list.contains(&"twitter (currently broken)".to_string()));
    }

    #[tokio::test]
    #[ignore = "requires the pinned yt-dlp binary, no network"]
    async fn live_offline_directory() {
        let binary = std::env::var_os("KAVA_TEST_YTDLP").unwrap_or_else(|| "yt-dlp".into());
        let (installed, recognition) = inspect_with(std::path::Path::new(&binary))
            .await
            .expect("yt-dlp --list-extractors");
        eprintln!(
            "{} extractors, {} synthetic matches, {} embed handlers",
            installed.len(),
            recognition.matched,
            recognition.embedded
        );
        assert!(
            recognition.unmatched.is_empty(),
            "{:?}",
            recognition.unmatched
        );
        assert_eq!((recognition.matched, recognition.embedded), (1732, 8));
    }

    #[test]
    fn samples_report_only_confirmed_formats() {
        let lines = b"Youtube:299+140\r\nInstagram:NA\nTwitter:mp4\nTwitter:mp4\nVimeo:hls\n";
        assert_eq!(successes(lines), vec!["youtube", "twitter"]);
        assert!(successes(b"Youtube:\nerror\nInstagram:None\n").is_empty());
    }

    #[test]
    fn rejects_partial_results_and_network_error_pages() {
        assert!(local_list(b"generic\nyoutube", &Cases::new()).is_none());
        assert!(publisher_incidents("<!doctype html>Service unavailable").is_none());
        assert!(publisher_incidents(" - **youtube**\n - **vimeo**").is_none());
    }

    #[test]
    fn distinguishes_cases_and_variants() {
        let document=" - **site**\n".repeat(510)+" - **YouTube**\n - **Instagram**\n - **instagram:user**: Profiles (**Currently broken**)\n";
        assert_eq!(
            publisher_incidents(&document).unwrap(),
            vec!["instagram:user"]
        );
        let mut bytes = "site\r\n".repeat(510).into_bytes();
        bytes.extend_from_slice(b"YouTube\r\ngeneric\r\nsouthpark.cc.com:espa\xf1ol\r\n");
        assert!(local_list(&bytes, &Cases::new())
            .unwrap()
            .0
            .iter()
            .any(|s| s == "southpark.cc.com:español"));
    }

    #[tokio::test]
    #[ignore = "reads the public yt-dlp support status"]
    async fn live_publisher_status() {
        let issues = published().await.expect("read publisher status");
        eprintln!("{} known extractor issues", issues.len());
    }
}
