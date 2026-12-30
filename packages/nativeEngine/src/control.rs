use std::{
    fmt, mem,
    sync::{Arc, atomic::Ordering},
};

use musetric_dsp::{
    page_mix::{PageShape, Room, Track},
    player::{Beats, Command, Player, Transport, words},
    render::{Piece, Renderer},
    reverb::Choice,
};
use rtrb::{Consumer, Producer};

use crate::{
    calibration::Listening,
    callback::Shared,
    capture::{Capture, Readiness},
    change::{Change, Fate, Returned},
    monitor::Monitor,
};

const SPARE_BUFFERS: usize = 64;
const KEPT_REFUSALS: usize = 256;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refused {
    Unknown,
    MicrophoneClosed,
    MicrophoneNotReady,
    MicrophoneMoved,
    Full,
    Takes,
    Unmounted,
    Closed,
    Volume,
}

impl fmt::Display for Refused {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Unknown => "the engine does not know the command",
            Self::MicrophoneClosed => "no microphone is open",
            Self::MicrophoneNotReady => "the microphone gives no sound yet",
            Self::MicrophoneMoved => {
                "the microphone hears farther behind the song than when it opened"
            }
            Self::Full => "the engine's queue is full",
            Self::Takes => "a take lies on the track of a stem",
            Self::Unmounted => "no song is loaded",
            Self::Closed => "the engine is closed",
            Self::Volume => "the system's volume is not a gain",
        })
    }
}

impl std::error::Error for Refused {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RoundTrip {
    Free,
    Held,
    Moved,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    Track(usize),
    Page(PageShape),
}

pub struct Control {
    changes: Producer<Change>,
    returned: Consumer<Returned>,
    sample_rate: u32,
    microphone: Option<Readiness>,
    microphone_built_in: bool,
    round_trip: RoundTrip,
    output: Option<String>,
    output_built_in: bool,
    microphone_output: Option<String>,
    microphone_last_output: Option<String>,
    spare: Vec<Vec<f32>>,
    refusals: Vec<Refusal>,
    lost_refusals: usize,
    song: Option<f64>,
    volumes: Vec<(String, f32)>,
    system_gain: Option<f32>,
}

impl Control {
    pub(crate) const fn new(
        changes: Producer<Change>,
        returned: Consumer<Returned>,
        sample_rate: u32,
    ) -> Self {
        Self {
            changes,
            returned,
            sample_rate,
            microphone: None,
            microphone_built_in: false,
            round_trip: RoundTrip::Free,
            output: None,
            output_built_in: false,
            microphone_output: None,
            microphone_last_output: None,
            spare: Vec::new(),
            refusals: Vec::new(),
            lost_refusals: 0,
            song: None,
            volumes: Vec::new(),
            system_gain: None,
        }
    }

    fn send(&mut self, change: Change) -> Result<(), Refused> {
        self.collect();
        self.changes.push(change).map_err(|_| Refused::Full)
    }

    pub fn collect(&mut self) {
        while let Ok(returned) = self.returned.pop() {
            match returned {
                Returned::Page {
                    shape,
                    samples,
                    fate,
                } => {
                    self.refuse(fate, Refusal::Page(shape));
                    self.keep(samples);
                }
                Returned::Track {
                    track,
                    layout,
                    fate,
                } => {
                    self.refuse(fate, Refusal::Track(track));
                    drop(layout);
                }
                Returned::Takes(spent) => drop(spent),
                Returned::Room(spent) => drop(spent),
                Returned::Beats(spent) => drop(spent),
                Returned::Capture(spent) => drop(spent),
                Returned::Listening(spent) => drop(spent),
                Returned::Monitor(spent) => drop(spent),
                Returned::Player(spent) => drop(spent),
            }
        }
    }

    fn refuse(&mut self, fate: Fate, refusal: Refusal) {
        if fate != Fate::Refused {
            return;
        }
        if self.refusals.len() < KEPT_REFUSALS {
            self.refusals.push(refusal);
        } else {
            self.lost_refusals += 1;
        }
    }

    #[must_use]
    pub const fn lost_refusals(&self) -> usize {
        self.lost_refusals
    }

    fn keep(&mut self, mut samples: Vec<f32>) {
        if self.spare.len() < SPARE_BUFFERS {
            samples.clear();
            self.spare.push(samples);
        }
    }

    pub fn buffer(&mut self) -> Vec<f32> {
        self.collect();
        self.spare.pop().unwrap_or_default()
    }

    pub fn take_refusals(&mut self) -> Vec<Refusal> {
        self.collect();
        mem::take(&mut self.refusals)
    }

    pub fn send_words(&mut self, command: &[f64]) -> Result<(), Refused> {
        self.apply(words::command(command).ok_or(Refused::Unknown)?)
    }

    pub fn apply(&mut self, command: Command) -> Result<(), Refused> {
        let takes = matches!(
            command,
            Command::Transport(Transport::StartRecording { .. })
        );
        if takes {
            self.require_take()?;
        }
        match command {
            Command::Transport(Transport::Remote(_)) if self.song.is_none() => {
                return Err(Refused::Unmounted);
            }
            Command::Mount { frame_count } => self.song = Some(frame_count),
            Command::Unmount => self.song = None,
            _ => (),
        }
        self.send(Change::Command(command))?;
        if takes {
            self.round_trip = RoundTrip::Held;
        }
        Ok(())
    }

    pub(crate) const fn song(&self) -> Option<f64> {
        self.song
    }

    pub fn require_microphone(&self) -> Result<(), Refused> {
        let microphone = self.microphone.as_ref().ok_or(Refused::MicrophoneClosed)?;
        microphone
            .is_ready()
            .then_some(())
            .ok_or(Refused::MicrophoneNotReady)
    }

    pub fn require_take(&self) -> Result<(), Refused> {
        self.require_microphone()?;
        (self.round_trip != RoundTrip::Moved)
            .then_some(())
            .ok_or(Refused::MicrophoneMoved)
    }

    pub(crate) fn move_round_trip(&mut self, told: bool) -> bool {
        if self.microphone.is_none() || self.round_trip == RoundTrip::Held {
            return false;
        }
        if told {
            self.round_trip = RoundTrip::Moved;
        }
        true
    }

    pub(crate) fn close_output(&mut self) {
        self.output = None;
        self.output_built_in = false;
    }

    pub(crate) fn open_output(&mut self, device_id: Option<String>, built_in: bool) -> bool {
        if self.microphone_output.is_none() {
            self.microphone_output.clone_from(&device_id);
        }
        let last = self.microphone_last_output.as_ref().zip(device_id.as_ref());
        let moved = self.microphone.is_some() && last.is_some_and(|(before, now)| before != now);
        if device_id.is_some() {
            self.microphone_last_output.clone_from(&device_id);
        }
        self.output = device_id;
        self.output_built_in = built_in;
        if let Err(refused) = self.follow_system_volume(None) {
            log::warn!("the kept song holds the volume of the last output: {refused}");
        }
        moved
    }

    pub fn hear_system_volume(
        &mut self,
        at: Option<f64>,
        levels: Vec<(String, f32)>,
    ) -> Result<(), Refused> {
        if levels
            .iter()
            .any(|(_, gain)| !gain.is_finite() || *gain < 0.0)
        {
            return Err(Refused::Volume);
        }
        self.volumes = levels;
        self.follow_system_volume(at)
    }

    fn follow_system_volume(&mut self, at: Option<f64>) -> Result<(), Refused> {
        let Some(output) = &self.output else {
            return Ok(());
        };
        let Some(&(_, gain)) = self.volumes.iter().find(|(device, _)| device == output) else {
            return Ok(());
        };
        if self.system_gain == Some(gain) {
            return Ok(());
        }
        self.send(Change::SystemVolume { at, gain })?;
        self.system_gain = Some(gain);
        Ok(())
    }

    pub(crate) const fn song_reaches_microphone(&self) -> bool {
        self.microphone_built_in && self.output_built_in
    }

    pub(crate) fn pair_microphone(&mut self) {
        self.microphone_output.clone_from(&self.output);
        self.microphone_last_output.clone_from(&self.output);
    }

    pub(crate) fn plays_elsewhere(&self) -> bool {
        let paired = self.microphone_output.as_ref().zip(self.output.as_ref());
        self.microphone.is_some() && paired.is_some_and(|(before, now)| before != now)
    }

    pub fn set_capture(&mut self, capture: Option<Box<Capture>>) -> Result<(), Refused> {
        let microphone = capture.as_ref().map(|opened| opened.readiness());
        let built_in = capture.as_ref().is_some_and(|opened| opened.is_built_in());
        self.send(Change::Capture(capture))?;
        self.microphone = microphone;
        self.microphone_built_in = built_in;
        self.round_trip = RoundTrip::Free;
        self.microphone_output = None;
        self.microphone_last_output = None;
        Ok(())
    }

    pub fn reserve(&mut self, slot_count: usize, track_count: usize) -> Result<(), Refused> {
        self.send(Change::Room(Room::new(slot_count, track_count)))
    }

    pub fn set_track(
        &mut self,
        track: usize,
        frame_count: i64,
        page_starts: Vec<i64>,
    ) -> Result<(), Refused> {
        let layout = Track::new(frame_count, page_starts);
        self.send(Change::Track { track, layout })
    }

    pub fn set_takes(&mut self, pieces: Vec<Piece>) -> Result<(), Refused> {
        let laid = Renderer::lay_out_takes(pieces).map_err(|_| Refused::Takes)?;
        self.send(Change::Takes(laid))
    }

    pub fn put_page(&mut self, shape: PageShape, samples: Vec<f32>) -> Result<(), Refused> {
        self.send(Change::Page { shape, samples })
    }

    pub fn drop_page(&mut self, track: usize, index: usize) -> Result<(), Refused> {
        self.send(Change::DropPage { track, index })
    }

    pub fn set_beats(&mut self, beats: Vec<i32>, downbeats: Vec<u8>) -> Result<(), Refused> {
        self.send(Change::Beats(Beats::new(beats, downbeats)))
    }

    pub fn set_metronome(&mut self, enabled: bool, volume: f64) -> Result<(), Refused> {
        self.send(Change::Metronome { enabled, volume })
    }

    pub fn set_input_gain(&mut self, gain: f32) -> Result<(), Refused> {
        self.send(Change::InputGain(gain))
    }

    pub fn set_monitor(&mut self, monitor: Option<Box<Monitor>>) -> Result<(), Refused> {
        self.send(Change::Monitor(monitor))
    }

    pub fn set_monitor_level(&mut self, level: f32) -> Result<(), Refused> {
        self.send(Change::MonitorLevel(level))
    }

    pub fn set_monitor_reverb(&mut self, choice: Choice) -> Result<(), Refused> {
        self.send(Change::MonitorReverb(choice))
    }

    pub(crate) fn set_listening(
        &mut self,
        listening: Option<Box<Listening>>,
    ) -> Result<(), Refused> {
        self.send(Change::Listening(listening))
    }

    #[cfg(feature = "measure")]
    pub fn set_gain(&mut self, gain: f32) -> Result<(), Refused> {
        self.send(Change::Gain(gain))
    }

    #[cfg(feature = "measure")]
    pub fn inject_fault(&mut self) -> Result<(), Refused> {
        self.send(Change::Fault)
    }

    pub fn restart(&mut self) -> Result<(), Refused> {
        self.song = None;
        self.send(Change::Restart(Box::new(Player::new(self.sample_rate))))
    }
}

pub struct Events {
    words: Consumer<f64>,
    shared: Arc<Shared>,
    failures: u32,
}

impl Events {
    pub(crate) const fn new(words: Consumer<f64>, shared: Arc<Shared>) -> Self {
        Self {
            words,
            shared,
            failures: 0,
        }
    }

    pub fn read(&mut self, into: &mut Vec<f64>) -> bool {
        let failures = self.shared.failures.load(Ordering::Acquire);
        let available = self.words.slots();
        if let Ok(chunk) = self.words.read_chunk(available) {
            let (first, second) = chunk.as_slices();
            into.extend_from_slice(first);
            into.extend_from_slice(second);
            chunk.commit_all();
        }
        let failed = failures != self.failures;
        self.failures = failures;
        failed
    }

    #[must_use]
    pub fn dropped_lines(&self) -> u64 {
        self.shared.dropped_lines.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn lost_words(&self) -> u64 {
        self.shared.lost_words.load(Ordering::Relaxed)
    }
}
