use std::{sync::Arc, thread, time::Duration};

use musetric_native_engine::take::{Cut, TakeReport, TakeStore};
use musetric_server::{
    EmbeddedServer, HostedTake, TakeEnd, TakeFormat, TakeKept, TakeRefusal, TakeStart, TakeState,
    TakeTap,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::{Engine, NO_HOST, PageChannel};

const END_POLL: Duration = Duration::from_millis(20);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TakeStartMessage {
    take_id: String,
    project_id: i64,
    recording_id: i64,
    sample_rate: i64,
    frame_count: i64,
    tempo: f64,
    transpose: i64,
    octave: i64,
    gain_db: f64,
}

impl TakeStartMessage {
    fn start(self, song_reaches_microphone: bool) -> (i64, TakeStart) {
        let format = TakeFormat {
            sample_rate: self.sample_rate,
            frame_count: self.frame_count,
            tempo: self.tempo,
            transpose: self.transpose,
            octave: self.octave,
            gain_db: self.gain_db,
            song_reaches_microphone,
        };
        let start = TakeStart {
            take_id: self.take_id,
            recording_id: self.recording_id,
            format,
        };
        (self.project_id, start)
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Refusal {
    Busy,
    Held,
    Failed,
    Ended,
    Microphone,
    Output,
}

#[derive(Serialize)]
#[serde(tag = "type", rename = "takeEnded", rename_all = "camelCase")]
struct TakeEnded {
    take_id: String,
    kept: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<Refusal>,
    lost_seconds: f64,
}

const fn name_kept(kept: TakeKept) -> &'static str {
    match kept {
        TakeKept::Recording => "recording",
        TakeKept::Unsaved => "unsaved",
        TakeKept::Nothing => "nothing",
    }
}

fn refusal_of(ended: Result<TakeEnd, TakeRefusal>, cut: Option<&Cut>) -> Option<Refusal> {
    match ended {
        Err(TakeRefusal::Invalid) => Some(Refusal::Failed),
        Err(TakeRefusal::Busy | TakeRefusal::Inactive) => Some(Refusal::Busy),
        Err(TakeRefusal::Held) => Some(Refusal::Held),
        Ok(end) if matches!(end.kept, TakeKept::Nothing) && end.fault.is_some() => {
            Some(Refusal::Failed)
        }
        Ok(_) => cut.map(name_cut),
    }
}

pub(super) const fn name_cut(cut: &Cut) -> Refusal {
    match cut {
        Cut::Microphone(_) => Refusal::Microphone,
        Cut::Output => Refusal::Output,
        _ => Refusal::Ended,
    }
}

struct HostStore {
    take: HostedTake,
    take_id: String,
    page: Arc<PageChannel>,
}

impl HostStore {
    fn wait_end(&self) -> Result<TakeEnd, TakeRefusal> {
        loop {
            match self.take.state() {
                TakeState::Ended(end) => return Ok(end),
                TakeState::Refused(refusal) => return Err(refusal),
                TakeState::Opening | TakeState::Recording | TakeState::Saving => {
                    thread::sleep(END_POLL);
                }
            }
        }
    }

    fn tell_end(self, report: &TakeReport) {
        let ended = self.wait_end();
        let cut = report.cut.as_ref();
        log::info!("the take {} ended as {ended:?}, {report:?}", self.take_id);
        self.page.tell(&TakeEnded {
            take_id: self.take_id,
            kept: ended.map_or("nothing", |end| name_kept(end.kept)),
            refusal: refusal_of(ended, cut),
            lost_seconds: report.lost_seconds(),
        });
    }
}

impl TakeStore for HostStore {
    fn write(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        self.take.write(start_frame, offset, samples);
    }

    fn write_played(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        self.take.write_played(start_frame, offset, samples);
    }

    fn unstored_frames(&self) -> u64 {
        self.take.unstored_frames()
    }

    fn is_open(&self) -> bool {
        matches!(self.take.state(), TakeState::Opening | TakeState::Recording)
    }

    fn finish(mut self: Box<Self>, report: TakeReport) {
        self.take.finish_at(report.tap.map(|tap| TakeTap {
            start_frame: tap.start_frame,
            offset: tap.offset,
        }));
        let spawned = thread::Builder::new()
            .name("musetric-take-end".to_owned())
            .spawn(move || self.tell_end(&report));
        if let Err(error) = spawned {
            log::error!("no thread waits for the end of a take: {error}");
        }
    }
}

#[tauri::command]
pub(super) fn start_take<R: Runtime>(
    app: AppHandle<R>,
    words: Vec<f64>,
    take: TakeStartMessage,
) -> Result<(), String> {
    let engine = app.state::<Engine>();
    let page = engine.page()?;
    engine.with(|native| {
        native.start_take(&words, |song_reaches_microphone| {
            let server = app.try_state::<EmbeddedServer>().ok_or(NO_HOST)?;
            let (project_id, start) = take.start(song_reaches_microphone);
            let take_id = start.take_id.clone();
            #[cfg(feature = "measure")]
            let hosted = server.measure_start_take(project_id, start)?;
            #[cfg(not(feature = "measure"))]
            let hosted = server.start_take(project_id, start);
            Ok(Box::new(HostStore {
                take_id,
                take: hosted,
                page,
            }))
        })
    })
}

#[tauri::command]
pub(super) fn answer<R: Runtime>(app: AppHandle<R>, number: u64) -> Result<(), String> {
    app.state::<Engine>().with(|native| {
        native.answer(number);
        Ok(())
    })
}
