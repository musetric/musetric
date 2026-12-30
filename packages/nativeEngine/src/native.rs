use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
};

use musetric_dsp::{
    page_window::Placement,
    player::{self, Command, Transport, words},
    render::STEM_COUNT,
};

pub use musetric_dsp::{
    page_window::Window,
    player::Loop,
    render::{Piece, StemLayout},
};

#[cfg(feature = "measure")]
use crate::CallbackTimes;
use crate::{
    Control, Refused,
    calibration::{ListenOrder, Listener, Plan},
    input::Microphone,
    messenger::{Messenger, Page, Shared},
    monitoring::Monitoring,
    open,
    output::{AudioThread, Output, SAMPLE_RATE, Started, VolumeTurn},
    pages::{Blob, Data, Failures, Feed, Laid, Loader, Masters, Order, Sound, Track},
    remote::{Card, Follower, Remote},
    route::Route,
    stream::{BLUETOOTH_DELAY_FRAMES, Choice, OutputThread},
    take::{Cut, END_LIMIT, Links, Recorder, TakeOrder, TakeStore},
    voice_level::{VoiceFinish, VoiceOrder},
};

const POISONED: &str = "the native engine's state is poisoned";
const UNKEPT: &str = "a take starts with a place that keeps it";
const UNPLACED_VOLUME: &str = "the engine knows not where this system turns its volume";
const NO_TAKE: &str = "the words do not start a take";

pub struct Take {
    pub track: usize,
    pub sound: Sound,
    pub layout: StemLayout,
    pub piece: Piece,
    pub sounding: bool,
}

pub struct Mount {
    pub project: i64,
    pub frame_count: f64,
    pub stems: Vec<StemLayout>,
    pub takes: Vec<Take>,
    pub resident_pages: usize,
}

pub struct Measured {
    pub output: String,
    pub underruns: i32,
    pub allocations: u32,
    pub callback_times: Vec<(u32, u32)>,
    #[cfg(feature = "measure")]
    pub longest_callback_micros: u32,
    pub take_frames: u64,
    pub input_lost_frames: u64,
    pub input_overruns: i32,
}

struct PageFailures(Arc<dyn Page>);

impl Failures for PageFailures {
    fn failed(&self, reason: String) {
        self.0.failed(&reason);
    }
}

pub struct Native {
    data: Arc<Mutex<Data>>,
    orders: Mutex<Sender<Order>>,
    shared: Arc<Shared>,
    threads: Vec<JoinHandle<()>>,
    microphone: Arc<Microphone>,
    monitoring: Arc<Monitoring>,
    takes: Sender<TakeOrder>,
    listening: Sender<ListenOrder>,
    route: Route,
    started_takes: AtomicU32,
    take_tracks: Mutex<Vec<usize>>,
    busy: Arc<AtomicBool>,
    volume_turn: Option<VolumeTurn>,
    #[cfg(feature = "measure")]
    times: Arc<CallbackTimes>,
}

fn empty() -> StemLayout {
    StemLayout {
        frame_count: 0,
        page_starts: Vec::new(),
    }
}

fn track_room(takes: &[Take]) -> usize {
    takes
        .iter()
        .map(|take| take.track + 1)
        .fold(STEM_COUNT, usize::max)
}

fn take_track(take: &Take) -> Track {
    Track {
        track: take.track,
        sound: take.sound.clone(),
        layout: take.layout.clone(),
        placement: Placement::take(
            take.piece.song_start,
            take.piece.tempo,
            frame_count_of(&take.layout),
        ),
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a take are far below the f64 mantissa"
)]
const fn frame_count_of(layout: &StemLayout) -> f64 {
    layout.frame_count as f64
}

fn begin_take(control: &mut Control, start: Transport) -> Result<bool, Refused> {
    if !control.plays_elsewhere() {
        return control.apply(Command::Transport(start)).map(|()| true);
    }
    log::info!("another output plays than the microphone opened with, so no take starts");
    let pause = Command::Transport(Transport::Remote(player::Remote::Pause));
    match control.apply(pause) {
        Ok(()) | Err(Refused::Unmounted) => Ok(false),
        Err(refused) => Err(refused),
    }
}

impl Native {
    pub fn start<O: Output>(
        masters: Arc<dyn Masters>,
        page: Arc<dyn Page>,
        card: Option<Arc<dyn Card>>,
        device_id: Option<String>,
    ) -> Result<Self, String> {
        let engine = open(SAMPLE_RATE);
        let data = Arc::new(Mutex::new(Data {
            control: engine.control,
            layout_revision: 0,
        }));
        let shared = Arc::new(Shared::default());
        let (orders, received) = mpsc::channel();
        let (report, accepted) = mpsc::channel();
        let (takes, ordered) = mpsc::channel();
        let (listening, followed) = mpsc::channel();
        let audio = AudioThread::new(engine.callback);
        let route = Route {
            page: Arc::clone(&page),
            data: Arc::downgrade(&data),
            takes: takes.clone(),
            listening: listening.clone(),
            sounding: audio.sounding(),
            pull: Arc::default(),
        };
        let control = OutputThread {
            audio: audio.clone(),
            shared: Arc::clone(&shared),
            page: Arc::clone(&page),
            route: route.clone(),
            data: Arc::clone(&data),
            device_id: RefCell::new(device_id),
            heard_through: RefCell::default(),
            bluetooth_delay: Cell::new(BLUETOOTH_DELAY_FRAMES),
        };
        let output = thread::Builder::new()
            .name("musetric-output".to_owned())
            .spawn(move || {
                control.run::<O>(|opened| {
                    report.send(opened).ok();
                });
            })
            .map_err(|error| error.to_string())?;
        let opened = accepted.recv().map_err(|error| error.to_string())?;
        if let Err(reason) = opened {
            output.join().ok();
            return Err(reason);
        }
        let feed = Feed {
            masters,
            data: Arc::clone(&data),
            failures: Arc::new(PageFailures(Arc::clone(&page))),
        };
        let loader = Loader::new(feed, received, SAMPLE_RATE);
        let microphone = Arc::new(Microphone::new(
            Arc::clone(&data),
            Arc::clone(&shared),
            route.clone(),
        ));
        let monitoring = Arc::new(Monitoring::new(
            Arc::clone(&data),
            Arc::clone(&shared),
            route.sounding.clone(),
        ));
        let links = Links {
            data: Arc::clone(&data),
            shared: Arc::clone(&shared),
            microphone: Arc::clone(&microphone),
            page: Arc::clone(&page),
            audio,
        };
        let listener = Listener::new(followed, Arc::clone(&data), Arc::clone(&page));
        let messenger = Messenger {
            events: engine.events,
            data: Arc::clone(&data),
            page,
            orders: orders.clone(),
            shared: Arc::clone(&shared),
            follower: card.map(Follower::new),
            clock_nanos: O::clock_nanos,
            recorder: Recorder::new(ordered, links),
            listener,
        };
        let threads = vec![
            output,
            spawn("musetric-pages", move || loader.run())?,
            spawn("musetric-messenger", move || messenger.run())?,
        ];
        Ok(Self {
            microphone,
            monitoring,
            route,
            takes,
            listening,
            started_takes: AtomicU32::new(0),
            data,
            orders: Mutex::new(orders),
            shared,
            threads,
            take_tracks: Mutex::new(Vec::new()),
            busy: engine.busy,
            volume_turn: O::VOLUME_TURN,
            #[cfg(feature = "measure")]
            times: engine.times,
        })
    }

    #[must_use]
    pub fn busy(&self) -> bool {
        self.busy.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn remote(&self) -> Remote {
        Remote::new(self.route.clone())
    }

    #[must_use]
    pub fn started(&self) -> Option<Started> {
        self.shared.started.lock().ok()?.clone()
    }

    #[must_use]
    pub fn describe_output(&self) -> String {
        self.started().map_or_else(
            || "no output until the first Play".to_owned(),
            |started| started.describe(),
        )
    }

    #[must_use]
    pub fn microphone(&self) -> Arc<Microphone> {
        Arc::clone(&self.microphone)
    }

    #[must_use]
    pub fn monitoring(&self) -> Arc<Monitoring> {
        Arc::clone(&self.monitoring)
    }

    pub fn choose_output(
        &self,
        device_id: Option<String>,
    ) -> Result<Receiver<Result<(), String>>, String> {
        let (answer, answered) = mpsc::channel();
        let earlier = self
            .shared
            .choice
            .lock()
            .map_err(|_| POISONED)?
            .replace(Choice { device_id, answer });
        if let Some(replaced) = earlier {
            replaced.answer.send(Ok(())).ok();
        }
        if let Some(output) = self.threads.first() {
            output.thread().unpark();
        }
        Ok(answered)
    }

    pub fn command(&self, words: &[f64]) -> Result<(), String> {
        let command = words::command(words).ok_or_else(|| Refused::Unknown.to_string())?;
        if matches!(
            command,
            Command::Transport(Transport::StartRecording { .. })
        ) {
            return Err(UNKEPT.to_owned());
        }
        if matches!(command, Command::Transport(Transport::FlushRecording)) {
            self.order_take(TakeOrder::Asked).ok();
        }
        self.data(|control| control.apply(command))
    }

    pub fn start_take(
        &self,
        words: &[f64],
        store: impl FnOnce(bool) -> Result<Box<dyn TakeStore>, String>,
    ) -> Result<(), String> {
        let Some(Command::Transport(Transport::StartRecording {
            revision,
            latency,
            frame,
            pass,
            ..
        })) = words::command(words)
        else {
            return Err(NO_TAKE.to_owned());
        };
        let song_reaches_microphone = self.data(|control| {
            control.require_take()?;
            Ok(control.song_reaches_microphone())
        })?;
        let take = f64::from(self.started_takes.fetch_add(1, Ordering::Relaxed));
        self.order_take(TakeOrder::Start {
            take,
            store: store(song_reaches_microphone)?,
        })?;
        let start = Transport::StartRecording {
            take,
            revision,
            latency,
            frame,
            pass,
            played: song_reaches_microphone,
        };
        let began = self.data(|control| begin_take(control, start));
        let reason = match &began {
            Ok(true) => return Ok(()),
            Ok(false) => Cut::Output,
            Err(_) => Cut::Engine,
        };
        self.order_take(TakeOrder::Refused { take, reason })?;
        began.map(|_| ())
    }

    fn order_take(&self, order: TakeOrder) -> Result<(), String> {
        self.takes.send(order).map_err(|error| error.to_string())
    }

    pub fn answer(&self, number: u64) {
        self.shared.answered.fetch_max(number, Ordering::AcqRel);
    }

    pub fn set_input_gain(&self, gain: f32) -> Result<(), String> {
        self.data(|control| control.set_input_gain(gain))
    }

    pub fn hear_system_volume(&self, nanos: i64, levels: Vec<(String, f32)>) -> Result<(), String> {
        let turn = self.volume_turn.ok_or(UNPLACED_VOLUME)?;
        let at = self.shared.clock().map(|clock| turn.at(&clock, nanos));
        self.data(|control| control.hear_system_volume(at, levels))
    }

    pub fn watch_input_level(&self, watched: bool) -> Result<(), String> {
        self.order_listening(ListenOrder::Level(watched))
    }

    pub fn calibrate(&self, search_offset: f64) -> Result<Plan, String> {
        self.data(|control| control.require_microphone())?;
        self.order_listening(ListenOrder::Calibrate { search_offset })?;
        Ok(Plan::KNOWN)
    }

    pub fn start_round(&self, gap: f64, lead: f64, heard: bool) -> Result<(), String> {
        self.order_listening(ListenOrder::Round { gap, lead, heard })
    }

    pub fn stop_calibration(&self) -> Result<(), String> {
        self.order_listening(ListenOrder::Stop)
    }

    pub fn start_voice_level(&self) -> Result<(), String> {
        let takes_out_song = self.data(|control| {
            control.require_microphone()?;
            Ok(control.song_reaches_microphone())
        })?;
        self.order_listening(ListenOrder::Voice(VoiceOrder::Start { takes_out_song }))
    }

    pub fn sing_voice_level(&self) -> Result<(), String> {
        self.order_listening(ListenOrder::Voice(VoiceOrder::Sing))
    }

    pub fn finish_voice_level(&self) -> Result<VoiceFinish, String> {
        let (answer, finish) = VoiceFinish::asked();
        self.order_listening(ListenOrder::Voice(VoiceOrder::Finish(answer)))?;
        Ok(finish)
    }

    pub fn tap_input(&self, tapped: bool) -> Result<(), String> {
        self.order_listening(ListenOrder::TapInput(tapped))
    }

    fn order_listening(&self, order: ListenOrder) -> Result<(), String> {
        self.listening
            .send(order)
            .map_err(|error| error.to_string())
    }

    fn order(&self, order: Order) -> Result<(), String> {
        let orders = self.orders.lock().map_err(|_| POISONED)?;
        orders.send(order).map_err(|error| error.to_string())
    }

    fn data<T>(
        &self,
        change: impl FnOnce(&mut Control) -> Result<T, Refused>,
    ) -> Result<T, String> {
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        change(&mut data.control).map_err(|refused| refused.to_string())
    }

    fn lay(&self, change: impl FnOnce(&mut Control) -> Result<(), Refused>) -> Result<u64, String> {
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.layout_revision += 1;
        change(&mut data.control).map_err(|refused| refused.to_string())?;
        Ok(data.layout_revision)
    }

    pub fn mount(&self, mount: Mount) -> Result<(), String> {
        let tracks = track_room(&mount.takes);
        self.lay(|data| {
            data.reserve(mount.resident_pages, tracks)?;
            for (track, layout) in mount.stems.iter().enumerate() {
                data.set_track(track, layout.frame_count, layout.page_starts.clone())?;
            }
            Ok(())
        })?;
        let mut loaded: Vec<Track> = mount
            .stems
            .into_iter()
            .enumerate()
            .map(|(stem, layout)| Track {
                track: stem,
                sound: Sound::Stored(Blob::Master {
                    project: mount.project,
                    stem,
                }),
                layout,
                placement: Placement::STEM,
            })
            .collect();
        let takes = self.lay_takes(&mount.takes, mount.resident_pages)?;
        loaded.extend(takes.tracks);
        self.data(|data| {
            data.apply(Command::Mount {
                frame_count: mount.frame_count,
            })
        })?;
        self.order(Order::Mount(Laid {
            tracks: loaded,
            layout_revision: takes.layout_revision,
        }))
    }

    fn lay_takes(&self, takes: &[Take], resident_pages: usize) -> Result<Laid, String> {
        let tracks: Vec<usize> = takes.iter().map(|take| take.track).collect();
        let mut held = self.take_tracks.lock().map_err(|_| POISONED)?;
        let layout_revision = self.lay(|data| {
            data.reserve(resident_pages, track_room(takes))?;
            for gone in held.iter().filter(|track| !tracks.contains(track)) {
                data.set_track(*gone, 0, Vec::new())?;
            }
            for take in takes {
                data.set_track(
                    take.track,
                    take.layout.frame_count,
                    take.layout.page_starts.clone(),
                )?;
            }
            let pieces = takes
                .iter()
                .filter(|take| take.sounding)
                .map(|take| take.piece)
                .collect();
            data.set_takes(pieces)
        })?;
        *held = tracks;
        Ok(Laid {
            tracks: takes.iter().map(take_track).collect(),
            layout_revision,
        })
    }

    pub fn set_takes(&self, takes: &[Take], resident_pages: usize) -> Result<(), String> {
        let laid = self.lay_takes(takes, resident_pages)?;
        self.order(Order::Takes(laid))
    }

    pub fn unmount(&self) -> Result<(), String> {
        self.data(|data| data.apply(Command::Unmount))?;
        self.lay_takes(&[], 0)?;
        self.lay(|data| {
            for stem in 0..STEM_COUNT {
                let layout = empty();
                data.set_track(stem, layout.frame_count, layout.page_starts)?;
            }
            Ok(())
        })?;
        self.order(Order::Unmount)
    }

    pub fn set_metronome(
        &self,
        beats: (Vec<i32>, Vec<u8>),
        enabled: bool,
        volume: f64,
    ) -> Result<(), String> {
        self.data(|data| {
            data.set_beats(beats.0, beats.1)?;
            data.set_metronome(enabled, volume)
        })
    }

    pub fn target(&self, window: Window) -> Result<(), String> {
        self.order(Order::Target(window))
    }

    #[cfg(feature = "measure")]
    pub fn measure(&self, gain: Option<f32>, fault: bool) -> Result<(), String> {
        self.data(|data| {
            if let Some(found) = gain {
                data.set_gain(found)?;
            }
            if fault {
                data.inject_fault()?;
            }
            Ok(())
        })
    }

    pub fn measured(&self) -> Result<Measured, String> {
        let clock = self.shared.told.lock().map_err(|_| POISONED)?.clock;
        let input = self.microphone.counts()?;
        Ok(Measured {
            output: self.describe_output(),
            underruns: clock.map_or(0, |found| found.xruns),
            allocations: clock.map_or(0, |found| found.allocations),
            take_frames: self.shared.take_frames.load(Ordering::Relaxed),
            input_lost_frames: input.losses.lost_frames,
            input_overruns: input.overruns,
            #[cfg(feature = "measure")]
            callback_times: self.times.read(),
            #[cfg(feature = "measure")]
            longest_callback_micros: self.times.take_longest(),
            #[cfg(not(feature = "measure"))]
            callback_times: Vec::new(),
        })
    }
}

fn spawn(name: &str, run: impl FnOnce() + Send + 'static) -> Result<JoinHandle<()>, String> {
    thread::Builder::new()
        .name(name.to_owned())
        .spawn(run)
        .map_err(|error| error.to_string())
}

impl Drop for Native {
    fn drop(&mut self) {
        let (ended, told) = mpsc::channel();
        if self
            .takes
            .send(TakeOrder::Cut(Cut::Closing, Some(ended)))
            .is_ok()
        {
            told.recv_timeout(END_LIMIT).ok();
        }
        self.microphone.close_any().ok();
        self.monitoring.close().ok();
        self.shared.quit.store(true, Ordering::Release);
        if let Ok(orders) = self.orders.lock() {
            drop(orders.send(Order::Quit));
        }
        for handle in &self.threads {
            handle.thread().unpark();
        }
        for handle in self.threads.drain(..) {
            handle.join().ok();
        }
    }
}
