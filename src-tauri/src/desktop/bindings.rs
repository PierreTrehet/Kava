//! One preset is reserved as a unit. No partial shortcut set on collision.
const ACTIONS: [&str; 5] = ["toggle", "previous", "next", "mute", "transfers"];
pub fn bind(
    preset: &str,
    mut reserve: impl FnMut(&'static str, &'static str) -> bool,
) -> Result<(), &'static str> {
    let keys = match preset {
        "off" => return Ok(()),
        "letters" => [
            "Ctrl+Alt+Shift+K",
            "Ctrl+Alt+Shift+J",
            "Ctrl+Alt+Shift+L",
            "Ctrl+Alt+Shift+M",
            "Ctrl+Alt+Shift+T",
        ],
        "function" => [
            "Ctrl+Alt+Shift+F5",
            "Ctrl+Alt+Shift+F6",
            "Ctrl+Alt+Shift+F7",
            "Ctrl+Alt+Shift+F8",
            "Ctrl+Alt+Shift+F9",
        ],
        _ => return Err("preset"),
    };
    for (key, action) in keys.into_iter().zip(ACTIONS) {
        if !reserve(key, action) {
            return Err(key);
        }
    }
    Ok(())
}
#[derive(Default, Clone, Copy, PartialEq)]
pub struct Activity {
    pub player: u8,
    pub active: usize,
    pub paused: usize,
    pub finishing: usize,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Labels {
    pub open: String,
    pub exit: String,
    pub background: String,
    pub quit_question: String,
    pub quit_detail: String,
    pub quit: String,
    pub continue_running: String,
    pub previous: String,
    pub next: String,
    pub mute: String,
    pub pause_playback: String,
    pub resume_playback: String,
    pub stopped: String,
    pub playing: String,
    pub on_pause: String,
    pub pause_transfers: String,
    pub resume_transfers: String,
    pub active: String,
    pub paused: String,
    pub finishing: String,
    pub no_jobs: String,
    pub newer_library: String,
    pub library_unavailable: String,
}

pub fn labels(language: &str) -> &'static Labels {
    use std::{collections::HashMap, sync::LazyLock};
    static TEXT: LazyLock<HashMap<String, Labels>> = LazyLock::new(|| {
        serde_json::from_str(include_str!("labels.json")).expect("invalid tray translations")
    });
    TEXT.get(language).unwrap_or_else(|| &TEXT["fr"])
}

impl Activity {
    pub fn playback(self, copy: &Labels) -> Option<&str> {
        match self.player {
            2 => Some(&copy.pause_playback),
            1 => Some(&copy.resume_playback),
            _ => None,
        }
    }
    pub fn transfers(self, copy: &Labels) -> Option<String> {
        if self.active > 0 {
            Some(format!("{} ({})", copy.pause_transfers, self.active))
        } else if self.paused > 0 {
            Some(format!("{} ({})", copy.resume_transfers, self.paused))
        } else {
            None
        }
    }
    pub fn summary(self, copy: &Labels) -> String {
        let playing = match self.player {
            2 => &copy.playing,
            1 => &copy.on_pause,
            _ => &copy.stopped,
        };
        let queue = if self.active > 0 {
            format!("{} ({})", copy.active, self.active)
        } else if self.finishing > 0 {
            format!("{} ({})", copy.finishing, self.finishing)
        } else if self.paused > 0 {
            format!("{} ({})", copy.paused, self.paused)
        } else {
            copy.no_jobs.clone()
        };
        format!("Kava · {playing} · {queue}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disabled_releases_all_and_conflict_identifies_the_unavailable_key() {
        let mut held = Vec::<&'static str>::new();
        let conflict = bind("letters", |key, action| {
            if action == "next" {
                return false;
            }
            held.push(key);
            true
        });
        assert_eq!(conflict, Err("Ctrl+Alt+Shift+L"));
        assert_eq!(held.len(), 2);
        held.clear();
        assert!(bind("off", |_, _| panic!("should not register shortcuts")).is_ok());
        assert!(bind("custom", |_, _| panic!(
            "arbitrary bindings are not supported"
        ))
        .is_err());
        let mut keys = vec![];
        bind("function", |key, _| {
            keys.push(key);
            true
        })
        .unwrap();
        keys.sort();
        keys.dedup();
        assert_eq!(keys.len(), 5);
    }
    #[test]
    fn playback_and_transfers_keep_independent_actions() {
        let mut activity = Activity::default();
        let fr = labels("fr");
        assert!(activity.playback(fr).is_none());
        assert!(activity.transfers(fr).is_none());
        activity.player = 2;
        activity.paused = 2;
        assert_eq!(activity.playback(fr), Some("Suspendre la lecture"));
        assert_eq!(
            activity.transfers(fr),
            Some("Reprendre les transferts (2)".to_owned())
        );
        assert_eq!(
            activity.transfers(labels("en")).as_deref(),
            Some("Resume transfers (2)")
        );
        activity.active = 1;
        assert_eq!(
            activity.transfers(fr),
            Some("Suspendre les transferts (1)".into())
        );
        activity.player = 1;
        activity.active = 0;
        activity.paused = 0;
        activity.finishing = 1;
        assert_eq!(activity.playback(fr), Some("Reprendre la lecture"));
        assert!(activity.transfers(fr).is_none());
        assert_eq!(
            activity.summary(fr),
            "Kava · Lecture en pause · Finalisation en cours (1)"
        );
        assert_eq!(labels("ar").quit, "إنهاء");
        assert!(std::ptr::eq(fr, labels("")));
    }
}
