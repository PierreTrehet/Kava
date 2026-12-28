//! Keep at most one verified song ahead in the existing mpv process.
//! No file supplied by a web page can enter the playlist through this API.
#[cfg(windows)]
use super::{json, BackendKind, MediaKind, MpvContext};
use crate::{
    media::AUDIO_EXTENSIONS,
    organizer::registered,
    path_utils::{normalize_path, normalize_path_str},
    state::AppState,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::State;

#[derive(Deserialize)]
pub struct Plan {
    id: String,
    path: String,
    db: f64,
    continuous: bool,
    next: Option<Song>,
}

#[derive(Deserialize)]
struct Song {
    id: String,
    path: String,
    db: f64,
    fade: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Joined {
    from: String,
    id: String,
}

fn audio(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Shape {
    db: f64,
    incoming: f64,
    outgoing: f64,
    duration: f64,
}

impl Shape {
    fn new(db: f64, incoming: f64, outgoing: f64, duration: f64) -> Result<Self> {
        ensure!(
            (-24.0..=12.0).contains(&db)
                && (0.0..=12.0).contains(&incoming)
                && (0.0..=12.0).contains(&outgoing),
            "Réglage audio incorrect."
        );
        let limit = if duration > 0.0 && duration.is_finite() {
            duration / 3.0
        } else {
            0.0
        };
        let outgoing = outgoing.min(limit);
        let incoming = if limit > 0.0 {
            incoming.min(limit)
        } else {
            incoming
        };
        Ok(Self {
            db,
            incoming,
            outgoing,
            duration: if outgoing > 0.0 { duration } else { 0.0 },
        })
    }

    // Only bounded numbers enter libavfilter. Both the volume slider and the original stay unchanged.
    fn filter(self) -> String {
        let mut filters = Vec::new();
        if self.db.abs() >= 0.001 {
            filters.push(format!("volume={:.3}dB", self.db));
            if self.db > 0.0 {
                filters.push("alimiter=limit=0.98:level=false:latency=true".into());
            }
        }
        if self.incoming >= 0.001 {
            filters.push(format!("afade=t=in:d={:.3}", self.incoming));
        }
        if self.outgoing >= 0.001 {
            filters.push(format!(
                "afade=t=out:st={:.3}:d={:.3}",
                self.duration - self.outgoing,
                self.outgoing
            ));
        }
        if filters.is_empty() {
            String::new()
        } else {
            format!("lavfi=[{}]", filters.join(","))
        }
    }
}

#[derive(Debug, PartialEq)]
struct Pending {
    from: String,
    id: String,
    path: String,
    shape: Shape,
}

#[derive(Default)]
pub(super) struct MixState {
    active: Shape,
    pending: Option<Pending>,
    pub(super) joined: Option<Joined>,
}

impl MixState {
    pub(super) fn starting(db: f64) -> Result<Self> {
        Ok(Self {
            active: Shape::new(db, 0., 0., 0.)?,
            ..Self::default()
        })
    }

    pub(super) fn filters(&self) -> String {
        self.active.filter()
    }

    pub(super) fn queued(&self) -> bool {
        self.pending.is_some()
    }

    fn observe(&mut self, playing: &str) -> Option<String> {
        let file = self.pending.as_ref()?;
        if !file.path.eq_ignore_ascii_case(&normalize_path_str(playing)) {
            return None;
        }
        let file = self.pending.take()?;
        self.joined = Some(Joined {
            from: file.from,
            id: file.id,
        });
        self.active = file.shape;
        Some(file.path)
    }
}

fn upcoming(state: &AppState, plan: &Plan) -> Option<Pending> {
    let song = plan.next.as_ref()?;
    if !plan.continuous || song.id == plan.id || song.id.is_empty() || song.id.len() > 512 {
        return None;
    }
    let file = registered(state, song.id.clone()).ok()?;
    let path = normalize_path(&file);
    if !audio(&file)
        || path.eq_ignore_ascii_case(&normalize_path_str(&plan.path))
        || !path.eq_ignore_ascii_case(&normalize_path_str(&song.path))
    {
        return None;
    }
    let shape = Shape::new(song.db, song.fade, 0., 0.).ok()?;
    Some(Pending {
        from: plan.id.clone(),
        id: song.id.clone(),
        path,
        shape,
    })
}

#[cfg(windows)]
impl MpvContext {
    pub(super) fn reached(&mut self, playing: &str) {
        if let Some(path) = self.mix.observe(playing) {
            self.current_path = Some(path);
            self.clock.cursor = None;
            // Retire the previous file so an arbitrarily long session never accumulates handles.
            let _ = self.send_simple(json!({"command":["playlist-clear"]}));
        }
    }

    fn property(&mut self, name: &str) -> Result<serde_json::Value> {
        let mut response = self.exchange(vec![json!({"command":["get_property", name]})])?;
        Ok(response[0]["data"].take())
    }

    fn set_shape(&mut self, shape: Shape) -> Result<()> {
        if shape != self.mix.active {
            self.send_simple(json!({"command":["set_property","af",shape.filter()]}))?;
            self.mix.active = shape;
            // Discard any already decoded samples from the old graph at a paused cursor.
            // In particular a limiter can retain its final 5 ms when replacing a fade.
            if let Some(cursor) = self.clock.cursor {
                self.seek(cursor)?;
            }
        }
        Ok(())
    }

    fn plan(&mut self, plan: Plan, next: Option<Pending>) -> Result<bool> {
        if self.mix.queued() {
            if let Some(playing) = self.property("path")?.as_str() {
                self.reached(playing);
            }
        }
        if self.kind != MediaKind::Audio
            || !self
                .current_path
                .as_ref()
                .is_some_and(|p| p.eq_ignore_ascii_case(&normalize_path_str(&plan.path)))
        {
            return Ok(false);
        }
        if self
            .mix
            .joined
            .as_ref()
            .is_some_and(|joined| joined.id == plan.id)
        {
            self.mix.joined = None;
        }
        let incoming = if plan.continuous {
            self.mix.active.incoming
        } else {
            0.0
        };
        let outgoing = next.as_ref().map_or(0.0, |song| song.shape.incoming);
        let duration = if outgoing > 0.0 {
            self.property("duration")?.as_f64().unwrap_or_default()
        } else {
            0.0
        };
        let shape = Shape::new(plan.db, incoming, outgoing, duration)?;
        if self.mix.pending != next {
            if self.mix.queued() {
                self.send_simple(json!({"command":["playlist-clear"]}))?;
                self.mix.pending = None;
            }
            if let Some(song) = next {
                self.send_simple(json!({"command":["loadfile",song.path,"append",-1,{"af":song.shape.filter()}]}))?;
                self.mix.pending = Some(song);
            }
        }
        self.set_shape(shape)?;
        Ok(self.mix.queued())
    }

    fn detach_upcoming(&mut self, ids: &[String]) -> Result<()> {
        if self
            .mix
            .pending
            .as_ref()
            .is_some_and(|song| ids.contains(&song.id))
        {
            if let Some(playing) = self.property("path")?.as_str() {
                self.reached(playing);
            }
            if self.mix.queued() {
                self.send_simple(json!({"command":["playlist-clear"]}))?;
                self.mix.pending = None;
                self.set_shape(Shape {
                    outgoing: 0.,
                    duration: 0.,
                    ..self.mix.active
                })?;
            }
        }
        if self
            .mix
            .joined
            .as_ref()
            .is_some_and(|song| ids.contains(&song.id))
        {
            self.stop()?;
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn player_mix(state: State<'_, AppState>, plan: Plan) -> Result<bool, String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        let next = upcoming(&state, &plan);
        #[cfg(windows)]
        {
            let mut player = state.player();
            if player.backend == BackendKind::Mpv {
                if let Some(ctx) = player.mpv_context.as_mut() {
                    return ctx.plan(plan, next).map_err(|e| e.to_string());
                }
            }
        }
        Ok(false)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn player_unqueue(state: State<'_, AppState>, ids: Vec<String>) -> Result<(), String> {
    let state = state.inner().clone();
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some(ctx) = state.player().mpv_context.as_mut() {
            ctx.detach_upcoming(&ids).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(all(windows, test))]
mod pcm_test;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gapless_album_parts_need_no_filter() {
        assert_eq!(Shape::default().filter(), "");
        let song = Shape::new(-2.0, 3.0, 5.0, 12.0).unwrap();
        let filter = song.filter();
        assert!(filter.contains("volume=-2.000dB"));
        assert!(filter.contains("afade=t=in:d=3.000"));
        assert!(filter.contains("afade=t=out:st=8.000:d=4.000"));
        assert!(!Shape::new(0., 0., 2., 0.)
            .unwrap()
            .filter()
            .contains("afade"));
        assert!(Shape::new(10., 0., 0., 0.)
            .unwrap()
            .filter()
            .contains("alimiter=limit=0.98:level=false:latency=true"));
        assert!(Shape::new(15., 0., 0., 0.).is_err());
        assert!(Shape::new(f64::NAN, 0., 0., 0.).is_err());
        assert!(Shape::new(0., 24., 0., 0.).is_err());
    }

    #[test]
    fn observed_file_name_is_required_for_a_native_handoff() {
        let plan = Pending {
            from: "a".into(),
            id: "b".into(),
            path: r"D:\mix\B.wav".into(),
            shape: Shape::new(-1., 2., 0., 0.).unwrap(),
        };
        let mut mix = MixState {
            pending: Some(plan),
            ..Default::default()
        };
        assert!(mix.observe(r"D:\mix\A.wav").is_none());
        assert!(mix.observe("").is_none());
        assert!(mix.joined.is_none());
        assert_eq!(
            mix.observe(r"d:\MIX\b.wav").as_deref(),
            Some(r"D:\mix\B.wav")
        );
        assert_eq!(mix.active.db, -1.);
        assert_eq!(mix.active.incoming, 2.);
        assert!(mix.pending.is_none());
        let info = mix.joined.as_ref().unwrap();
        assert_eq!(info.from, "a");
        assert_eq!(info.id, "b");
        assert!(mix.observe(r"D:\mix\B.wav").is_none());
    }

    #[test]
    fn only_local_audio_is_eligible_for_preloading() {
        assert!(audio(Path::new("Encore.FlAc")));
        assert!(!audio(Path::new("Encore.mp4")));
        assert!(!audio(Path::new("liste.m3u8")));
        assert!(!audio(Path::new("couverture.jpg")));
    }
}
