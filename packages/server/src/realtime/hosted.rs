use std::{
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use musetric_db::BoxedError;
use musetric_dsp::render::CHANNELS;
use tokio::{
    runtime::Handle,
    sync::{
        mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
        watch,
    },
    time::{Instant, sleep},
};

use crate::{
    realtime::{
        Rooms, SAVE_POLL, Take, TakeRefusal, TakeStart, TakeTap, claim_room, events, open_take,
        packet::{self, MAX_FRAMES, StreamPacket},
        rooms::{Begin, MemberId, Turn},
        save_left, save_take, settle_take,
    },
    recording::StorageFault,
    storage::Storage,
};

const STORED_FRAMES: usize = 4096;
const STORE_RETRY: Duration = Duration::from_millis(250);
const STORE_LIMIT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TakeState {
    Opening,
    Recording,
    Saving,
    Refused(TakeRefusal),
    Ended(TakeEnd),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TakeEnd {
    pub kept: TakeKept,
    pub missing_frames: u64,
    pub fault: Option<StorageFault>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TakeKept {
    Recording,
    Unsaved,
    Nothing,
}

struct Progress {
    state: Mutex<TakeState>,
    unstored: AtomicU64,
    finished: AtomicBool,
    tap: Mutex<Option<TakeTap>>,
    #[cfg(test)]
    save_gate: Arc<tokio::sync::RwLock<()>>,
}

impl Progress {
    fn create() -> Self {
        Self {
            state: Mutex::new(TakeState::Opening),
            unstored: AtomicU64::new(0),
            finished: AtomicBool::new(false),
            tap: Mutex::new(None),
            #[cfg(test)]
            save_gate: Arc::default(),
        }
    }

    fn enter(&self, state: TakeState) {
        *lock(&self.state) = state;
    }

    fn unstored(&self) -> u64 {
        self.unstored.load(Ordering::Relaxed)
    }
}

struct LiveTake {
    project_id: i64,
    take_id: String,
    rooms: Arc<Rooms>,
    held: Mutex<Option<Vec<StreamPacket>>>,
}

impl LiveTake {
    fn show(&self, chunk: StreamPacket) {
        match lock(&self.held).as_mut() {
            Some(held) => hold(held, chunk),
            None => self.send(&chunk),
        }
    }

    fn send(&self, chunk: &StreamPacket) {
        if let Ok(shown) = packet::live(&self.take_id, chunk) {
            self.rooms.show_live(self.project_id, shown);
        }
    }

    fn open(&self, start: &TakeStart) {
        let mut held = lock(&self.held);
        self.rooms.run_hosted_take(self.project_id, start);
        for chunk in held.take().into_iter().flatten() {
            self.send(&chunk);
        }
    }
}

pub struct ShownTake(LiveTake);

impl ShownTake {
    pub(crate) const fn create(rooms: Arc<Rooms>, project_id: i64, take_id: String) -> Self {
        Self(LiveTake {
            project_id,
            take_id,
            rooms,
            held: Mutex::new(None),
        })
    }

    pub fn show(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        self.0.send(&StreamPacket {
            start_frame,
            offset,
            samples,
        });
    }
}

pub struct HostedTake {
    owner: (i64, MemberId),
    rooms: Arc<Rooms>,
    samples: Option<UnboundedSender<StreamPacket>>,
    played: Option<UnboundedSender<StreamPacket>>,
    live: Arc<LiveTake>,
    progress: Arc<Progress>,
}

impl HostedTake {
    pub(crate) fn start(
        runtime: &Handle,
        (rooms, storage): (Arc<Rooms>, Arc<Storage>),
        project_id: i64,
        start: TakeStart,
    ) -> Self {
        let owner = (project_id, rooms.name_member());
        let (samples, incoming) = unbounded_channel();
        let (played, heard) = unbounded_channel();
        let progress = Arc::new(Progress::create());
        let live = Arc::new(LiveTake {
            project_id,
            take_id: start.take_id.clone(),
            rooms: Arc::clone(&rooms),
            held: Mutex::new(Some(Vec::new())),
        });
        let recorder = Recorder {
            owner,
            rooms: Arc::clone(&rooms),
            storage,
            live: Arc::clone(&live),
            progress: Arc::clone(&progress),
            intake: Intake {
                incoming,
                ahead: None,
                closing: rooms.closing(),
            },
            played: heard,
        };
        let turn = rooms.queue_take(project_id);
        let entered = rooms.enter();
        runtime.spawn(async move {
            recorder.record(turn, &start).await;
            drop(entered);
        });
        Self {
            owner,
            rooms,
            samples: Some(samples),
            played: Some(played),
            live,
            progress,
        }
    }

    pub fn write(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        let Some(sender) = &self.samples else {
            return;
        };
        let chunk = StreamPacket {
            start_frame,
            offset,
            samples,
        };
        self.progress
            .unstored
            .fetch_add(chunk.samples.len() as u64, Ordering::Relaxed);
        if sender.send(chunk.clone()).is_ok() {
            self.live.show(chunk);
        }
    }

    pub fn write_played(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        if let Some(sender) = &self.played {
            let _ = sender.send(StreamPacket {
                start_frame,
                offset,
                samples,
            });
        }
    }

    pub fn finish_at(&mut self, tap: Option<TakeTap>) {
        *lock(&self.progress.tap) = tap;
        self.finish();
    }

    pub fn finish(&mut self) {
        self.samples = None;
        self.played = None;
        self.progress.finished.store(true, Ordering::SeqCst);
        self.rooms.save_session(self.owner.0, self.owner.1);
    }

    #[must_use]
    pub fn state(&self) -> TakeState {
        *lock(&self.progress.state)
    }

    #[must_use]
    pub fn unstored_frames(&self) -> u64 {
        self.progress.unstored()
    }
}

impl Drop for HostedTake {
    fn drop(&mut self) {
        self.finish();
    }
}

struct Recorder {
    owner: (i64, MemberId),
    rooms: Arc<Rooms>,
    storage: Arc<Storage>,
    live: Arc<LiveTake>,
    progress: Arc<Progress>,
    intake: Intake,
    played: UnboundedReceiver<StreamPacket>,
}

impl Recorder {
    async fn record(mut self, mut turn: Turn, start: &TakeStart) {
        let ended = match self.open(&mut turn, start).await {
            Ok(take) => {
                self.live.open(start);
                TakeState::Ended(self.run(take).await)
            }
            Err(unopened) => unopened,
        };
        self.progress.enter(ended);
        turn.pass();
    }

    async fn open(&mut self, turn: &mut Turn, start: &TakeStart) -> Result<Take, TakeState> {
        if !start.format.is_valid() {
            return Err(TakeState::Refused(TakeRefusal::Invalid));
        }
        let (project_id, member) = self.owner;
        let waited = turn.come().await;
        let claimed = claim_room(&self.rooms, &self.storage, project_id).await;
        if !self.begin(waited || claimed).await {
            return Err(TakeState::Refused(TakeRefusal::Busy));
        }
        save_left(&self.rooms, &self.storage, project_id).await;
        let deadline = Instant::now() + STORE_LIMIT;
        let opened = loop {
            let opened = open_take(&self.storage, project_id, start).await;
            if opened.is_ok() || !self.tries_again(deadline).await {
                break opened;
            }
        };
        if !matches!(opened, Ok(Some(_))) {
            self.rooms.end_session(project_id, member);
        }
        match opened {
            Ok(Some(take)) => Ok(take),
            Ok(None) => Err(TakeState::Refused(TakeRefusal::Inactive)),
            Err(error) => {
                let fault = Some(StorageFault::of(&error));
                Err(TakeState::Ended(self.end(TakeKept::Nothing, fault)))
            }
        }
    }

    async fn begin(&self, mut waited: bool) -> bool {
        let (project_id, member) = self.owner;
        loop {
            match self.rooms.begin_session(project_id, member) {
                Begin::Started => break,
                Begin::Busy if !waited => return false,
                Begin::Busy | Begin::Saving => sleep(SAVE_POLL).await,
            }
            waited = true;
        }
        if self.progress.finished.load(Ordering::SeqCst) {
            self.rooms.save_session(project_id, member);
        }
        true
    }

    async fn run(&mut self, mut take: Take) -> TakeEnd {
        self.progress.enter(TakeState::Recording);
        let stored = self.store(&mut take).await;
        self.intake.incoming.close();
        self.played.close();
        self.keep_played(&mut take).await;
        let tap = *lock(&self.progress.tap);
        if let Some(found) = tap {
            let _ = take.session.end_at_tap(found).await;
        }
        for moved in take.session.settle().await {
            let event = events::run_moved(&take.id, moved);
            self.rooms.broadcast_event(self.owner.0, &event);
        }
        self.progress.enter(TakeState::Saving);
        #[cfg(test)]
        drop(self.progress.save_gate.read().await);
        let saved = save_take(&self.rooms, &self.storage, self.owner, take).await;
        settle_take(&self.rooms, &self.storage, self.owner, &saved).await;
        let cut = stored.err().map(|error| StorageFault::of(&error));
        let kept = match saved.fault {
            Some(_) => TakeKept::Unsaved,
            None if saved.has_sound => TakeKept::Recording,
            None => TakeKept::Nothing,
        };
        self.end(kept, cut.or(saved.fault))
    }

    fn end(&self, kept: TakeKept, fault: Option<StorageFault>) -> TakeEnd {
        TakeEnd {
            kept,
            missing_frames: self.progress.unstored(),
            fault,
        }
    }

    async fn store(&mut self, take: &mut Take) -> Result<(), BoxedError> {
        while let Some(chunk) = self.intake.next().await {
            let written = self.write(take, &chunk).await?;
            for moved in take.session.take_moved() {
                let event = events::run_moved(&take.id, moved);
                self.rooms.broadcast_event(self.owner.0, &event);
            }
            self.progress
                .unstored
                .fetch_sub(chunk.samples.len() as u64, Ordering::Relaxed);
            self.show_peaks(take, &chunk, written).await;
            self.keep_played(take).await;
        }
        Ok(())
    }

    async fn keep_played(&mut self, take: &mut Take) {
        let mut held: Option<StreamPacket> = None;
        while let Ok(chunk) = self.played.try_recv() {
            if let Some(longer) = held
                .as_mut()
                .filter(|longer| continues_played(longer, &chunk))
            {
                longer.samples.extend_from_slice(&chunk.samples);
                continue;
            }
            if let Some(done) = held.replace(chunk) {
                write_played(take, &done).await;
            }
        }
        if let Some(done) = held {
            write_played(take, &done).await;
        }
    }

    async fn write(&self, take: &mut Take, chunk: &StreamPacket) -> Result<usize, BoxedError> {
        let deadline = Instant::now() + STORE_LIMIT;
        loop {
            let written = take
                .session
                .write_chunk(chunk.start_frame, chunk.offset, &chunk.samples)
                .await;
            if written.is_ok() || !self.tries_again(deadline).await {
                return written;
            }
        }
    }

    async fn tries_again(&self, deadline: Instant) -> bool {
        if Instant::now() >= deadline || self.rooms.is_closing() {
            return false;
        }
        sleep(STORE_RETRY).await;
        true
    }

    async fn show_peaks(&self, take: &mut Take, chunk: &StreamPacket, written: usize) {
        let patched = take
            .session
            .patch_peaks(chunk.start_frame, chunk.offset, &chunk.samples[..written])
            .await;
        if let Ok(Some(patch)) = patched {
            let changed =
                events::peaks_changed(take.recording_id, patch.start_peak_index, &patch.peaks);
            self.rooms.broadcast_event(self.owner.0, &changed);
        }
    }
}

struct Intake {
    incoming: UnboundedReceiver<StreamPacket>,
    ahead: Option<StreamPacket>,
    closing: watch::Receiver<bool>,
}

impl Intake {
    async fn receive(&mut self) -> Option<StreamPacket> {
        tokio::select! {
            biased;
            _ = self.closing.wait_for(|closed| *closed) => {}
            received = self.incoming.recv() => return received,
        }
        self.incoming.close();
        self.incoming.recv().await
    }

    async fn next(&mut self) -> Option<StreamPacket> {
        let mut chunk = match self.ahead.take() {
            Some(chunk) => chunk,
            None => self.receive().await?,
        };
        while chunk.samples.len() < STORED_FRAMES {
            let Some(next) = self.receive().await else {
                break;
            };
            if !continues(&chunk, &next) {
                self.ahead = Some(next);
                break;
            }
            chunk.samples.extend_from_slice(&next.samples);
        }
        Some(chunk)
    }
}

fn hold(held: &mut Vec<StreamPacket>, chunk: StreamPacket) {
    let longer = held.last_mut().filter(|last| {
        continues(last, &chunk) && last.samples.len() + chunk.samples.len() <= MAX_FRAMES
    });
    match longer {
        Some(packet) => packet.samples.extend_from_slice(&chunk.samples),
        None => held.push(chunk),
    }
}

fn continues(chunk: &StreamPacket, next: &StreamPacket) -> bool {
    next.start_frame == chunk.start_frame
        && next.offset > 0
        && u64::from(next.offset) == u64::from(chunk.offset) + chunk.samples.len() as u64
}

fn continues_played(chunk: &StreamPacket, next: &StreamPacket) -> bool {
    let frames = chunk.samples.len() / CHANNELS;
    next.start_frame == chunk.start_frame
        && next.offset > 0
        && u64::from(next.offset) == u64::from(chunk.offset) + frames as u64
        && frames < STORED_FRAMES
}

async fn write_played(take: &mut Take, chunk: &StreamPacket) {
    take.session
        .write_played(chunk.start_frame, chunk.offset, &chunk.samples)
        .await;
}

fn lock<Value>(shared: &Mutex<Value>) -> MutexGuard<'_, Value> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::{
        fs::{create_dir, read_dir, remove_dir, remove_file, symlink_metadata, write},
        io::ErrorKind,
        ops::Range,
        path::{Path, PathBuf},
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use axum::extract::ws::Message;
    use musetric_db::{BoxedError, RecordingLayer, RecordingPiece, RecordingRun, blob_path};
    use musetric_dsp::{cancel::SpeakerPath, join::FADE};
    use serde_json::Value;
    use tokio::{
        runtime::Handle,
        sync::{Semaphore, mpsc::UnboundedReceiver},
        time::{Instant, advance, sleep, timeout},
    };

    use super::{HostedTake, STORE_LIMIT, STORED_FRAMES, ShownTake, TakeEnd, TakeKept, TakeState};
    use crate::{
        blobs::recording_area,
        garbage::collect,
        realtime::{
            Rooms, SAVE_POLL, TakeRefusal, TakeStart, TakeTap,
            rooms::{Begin, LIVE_PACKETS, Outgoing},
            session::to_pcm,
            spawn_cleaning,
            voice::{Separated, Separation, Separator, TakeSound, spawn_voices},
        },
        recording::{StorageFault, TakeFormat, recover_takes, set_fresh_applied},
        storage::Storage,
        test_workspace::Workspace,
    };

    const PROJECT: &str = "
      INSERT INTO Project (id, name, sampleRate, frameCount)
      VALUES (1, 'Fixture project', 48000, 4800000);
      INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'Recording 1', 1);
    ";
    const REFUSE_PIECES: &str = "
      CREATE TRIGGER refuse_piece BEFORE INSERT ON RecordingPiece
      BEGIN SELECT RAISE(ABORT, 'the disk refused'); END;
    ";
    const TAKE_PIECES: &str = "DROP TRIGGER refuse_piece;";
    const SAMPLE_RATE: usize = 48_000;
    const SONG_FRAME_COUNT: usize = 100 * SAMPLE_RATE;
    const PACKET_FRAMES: usize = 480;
    const PATIENCE: Duration = Duration::from_secs(30);
    const SAVED: TakeState = TakeState::Ended(TakeEnd {
        kept: TakeKept::Recording,
        missing_frames: 0,
        fault: None,
    });

    struct Host {
        workspace: Workspace,
        storage: Arc<Storage>,
        rooms: Arc<Rooms>,
    }

    impl Host {
        fn create() -> Self {
            let workspace = Workspace::new();
            workspace.seed(PROJECT);
            let storage = workspace.create_storage();
            Self {
                workspace,
                storage,
                rooms: Arc::new(Rooms::create()),
            }
        }

        fn start(&self, take_id: &str) -> HostedTake {
            self.start_with(take_id, false)
        }

        fn start_on_the_speaker(&self, take_id: &str) -> HostedTake {
            self.start_with(take_id, true)
        }

        fn start_with(&self, take_id: &str, song_reaches_microphone: bool) -> HostedTake {
            let start = TakeStart {
                take_id: take_id.to_owned(),
                recording_id: 1,
                format: TakeFormat {
                    sample_rate: 48_000,
                    frame_count: i64::try_from(SONG_FRAME_COUNT).expect("the song should fit"),
                    tempo: 1.0,
                    transpose: 0,
                    octave: 0,
                    gain_db: 0.0,
                    song_reaches_microphone,
                },
            };
            let host = (Arc::clone(&self.rooms), Arc::clone(&self.storage));
            HostedTake::start(&Handle::current(), host, 1, start)
        }

        fn pieces(&self) -> Vec<RecordingPiece> {
            self.storage
                .database
                .recording_pieces(1)
                .expect("the recording pieces should be readable")
        }

        fn runs(&self) -> Vec<RecordingRun> {
            self.storage
                .database
                .recording_runs(1)
                .expect("the runs beside the pieces should be readable")
        }

        fn clean(&self) {
            spawn_cleaning(&self.rooms, &self.storage);
        }

        async fn cleaned(&self) {
            wait_until("the takes on the speaker should be cleaned", || {
                self.runs().iter().all(|run| run.cleaned)
            })
            .await;
        }

        fn speaker_path(&self) -> Option<String> {
            self.storage
                .database
                .speaker_path(1)
                .expect("the path of the speaker should be readable")
        }

        fn has_blob(&self, blob_id: &str) -> bool {
            blob_path(&self.storage.blobs_path, blob_id).exists()
        }

        fn heard(&self) -> Vec<(i64, Vec<i16>)> {
            self.pieces()
                .iter()
                .filter(|piece| piece.layer == RecordingLayer::Fresh)
                .map(|piece| (piece.song_start_frame, self.read(&piece.blob_id)))
                .collect()
        }

        fn read(&self, blob_id: &str) -> Vec<i16> {
            std::fs::read(blob_path(&self.storage.blobs_path, blob_id))
                .expect("the recording piece should exist")[44..]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| i16::from_le_bytes(*pair))
                .collect()
        }

        fn refuse_folders(&self) -> PathBuf {
            let obstacle = recording_area(&self.storage.work_path, 1);
            std::fs::create_dir_all(obstacle.parent().expect("the project should have a folder"))
                .expect("the project's folder should be created");
            write(&obstacle, "").expect("the obstacle should be created");
            obstacle
        }

        fn refuse_writes(&self) -> PathBuf {
            let newest = read_dir(recording_area(&self.storage.work_path, 1))
                .expect("the take should have a folder")
                .map(|area| area.expect("the folder should be readable").path())
                .max()
                .expect("the folder of the take should be there");
            let obstacle = newest.join("take.json.next");
            create_dir(&obstacle).expect("the obstacle should be created");
            obstacle
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the fixture is far shorter than 2^24 frames"
    )]
    fn voice(frames: Range<usize>) -> Vec<f32> {
        frames
            .map(|frame| 0.6 * libm::cosf((frame % SAMPLE_RATE) as f32 * 0.02))
            .collect()
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the fixture is far shorter than 2^24 frames"
    )]
    fn song(frames: Range<usize>) -> Vec<f32> {
        frames
            .flat_map(|frame| {
                let left = 0.3 * libm::sinf(frame as f32 * 0.005);
                [left, -left / 2.0]
            })
            .collect()
    }

    fn sing_on_the_speaker(take: &HostedTake, start_frame: u32, frames: Range<usize>) {
        for offset in frames.clone().step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(frames.end);
            let at = u32::try_from(offset).expect("the offset should fit");
            take.write_played(start_frame, at, song(offset..end));
            take.write(start_frame, at, voice(offset..end));
        }
    }

    fn stored(samples: &[f32]) -> Vec<i16> {
        samples.iter().map(|sample| to_pcm(*sample)).collect()
    }

    fn sing(take: &HostedTake, frames: Range<usize>) {
        for offset in frames.clone().step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(frames.end);
            take.write(
                0,
                u32::try_from(offset).expect("the offset should fit"),
                voice(offset..end),
            );
        }
    }

    async fn wait_until(what: &str, met: impl Fn() -> bool) {
        let waiting = async {
            while !met() {
                sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(PATIENCE, waiting).await.expect(what);
    }

    async fn wait_for(take: &HostedTake, state: TakeState) {
        wait_until("the take should come to its state", || {
            take.state() == state
        })
        .await;
    }

    fn has_ended(take: &HostedTake) -> bool {
        matches!(take.state(), TakeState::Refused(_) | TakeState::Ended(_))
    }

    async fn settle(take: &mut HostedTake) -> TakeState {
        take.finish();
        wait_until("the take should end", || has_ended(take)).await;
        take.state()
    }

    #[derive(Debug, PartialEq)]
    enum Shown {
        Event(String, Option<String>),
        Live(String, usize, Vec<f32>),
    }

    fn read_number(bytes: &[u8], place: usize) -> usize {
        let word = bytes[place * 4..place * 4 + 4]
            .try_into()
            .expect("a word should have 4 bytes");
        u32::from_le_bytes(word) as usize
    }

    fn read_live(bytes: &[u8]) -> Shown {
        assert_eq!(read_number(bytes, 0), 0);
        let name_length = read_number(bytes, 3);
        let name = String::from_utf8(bytes[16..16 + name_length].to_vec())
            .expect("the name of the take should be text");
        let samples: Vec<f32> = bytes[16 + name_length.next_multiple_of(4)..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|sample| f32::from_le_bytes(*sample))
            .collect();
        assert_eq!(samples.len(), read_number(bytes, 2));
        Shown::Live(name, read_number(bytes, 1), samples)
    }

    fn read_shown(page: &mut UnboundedReceiver<Outgoing>) -> Vec<Shown> {
        std::iter::from_fn(|| page.try_recv().ok())
            .map(|outgoing| match outgoing.message {
                Message::Binary(bytes) => read_live(&bytes),
                Message::Text(text) => {
                    let event: Value =
                        serde_json::from_str(&text).expect("the event should be json");
                    Shown::Event(
                        event["type"]
                            .as_str()
                            .expect("an event has a type")
                            .to_owned(),
                        event["sessionId"].as_str().map(str::to_owned),
                    )
                }
                other => panic!("the room should send only events and sound, not {other:?}"),
            })
            .collect()
    }

    fn live_sound(shown: &[Shown]) -> Vec<f32> {
        let mut heard = Vec::new();
        for item in shown {
            if let Shown::Live(_, offset, samples) = item {
                assert_eq!(*offset, heard.len());
                heard.extend_from_slice(samples);
            }
        }
        heard
    }

    fn events_of(shown: &[Shown]) -> Vec<(&str, Option<&str>)> {
        shown
            .iter()
            .filter_map(|item| match item {
                Shown::Event(kind, take) => Some((kind.as_str(), take.as_deref())),
                Shown::Live(..) => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn stores_a_take_and_shows_it_to_the_room_while_it_is_sung() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let mut take = host.start("take");

        sing(&take, 0..10_000);
        let state = settle(&mut take).await;

        assert_eq!(state, SAVED);
        assert_eq!(host.heard(), [(0, stored(&voice(0..10_000)))]);
        let shown = read_shown(&mut page);
        assert_eq!(live_sound(&shown), voice(0..10_000));
        assert!(
            shown
                .iter()
                .all(|item| !matches!(item, Shown::Live(name, ..) if name != "take"))
        );
        assert_eq!(
            events_of(&shown),
            [
                ("recording.started", Some("take")),
                ("recording.peaksChanged", None),
                ("recording.peaksChanged", None),
                ("recording.peaksChanged", None),
                ("recording.finished", Some("take")),
                ("recording.changed", None),
                ("recording.list", None),
            ]
        );
    }

    #[tokio::test]
    async fn tells_the_room_how_far_a_run_that_lands_on_the_take_moves() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let mut take = host.start("take");

        sing(&take, 0..10_000);
        let late = voice(3_900..7_900);
        for offset in (0..late.len()).step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(late.len());
            take.write(
                4_000,
                u32::try_from(offset).expect("the offset should fit"),
                late[offset..end].to_vec(),
            );
        }
        let state = settle(&mut take).await;

        assert_eq!(state, SAVED);
        let moved: Vec<Value> = std::iter::from_fn(|| page.try_recv().ok())
            .filter_map(|outgoing| match outgoing.message {
                Message::Text(text) => serde_json::from_str::<Value>(&text).ok(),
                _ => None,
            })
            .filter(|event| event["type"] == "recording.runMoved")
            .collect();
        assert_eq!(
            moved,
            [serde_json::json!({
                "type": "recording.runMoved",
                "sessionId": "take",
                "run": 1,
                "startFrame": 4_000,
                "shift": -100,
            })],
            "the room hears once how far the run moved"
        );
        let heard = host.heard();
        let sample_at = |song: usize, (start, samples): &(i64, Vec<i16>)| {
            let offset = song.checked_sub(usize::try_from(*start).ok()?)?;
            samples.get(offset).copied()
        };
        let at = |song: usize| heard.iter().rev().find_map(|piece| sample_at(song, piece));
        let past_the_fade: Vec<Option<i16>> = (5_000..5_400).map(at).collect();
        let sung: Vec<Option<i16>> = stored(&late[1_100..1_500]).into_iter().map(Some).collect();
        assert_eq!(
            past_the_fade, sung,
            "the run sung 100 frames late lies where its voice meets the take"
        );
    }

    #[tokio::test]
    async fn tells_a_page_that_joins_of_the_take_only_while_it_runs() {
        let host = Host::create();
        let mut take = host.start("take");
        wait_for(&take, TakeState::Recording).await;

        let (_, mut page) = host.rooms.join(1);

        let shown = read_shown(&mut page);
        assert_eq!(events_of(&shown), [("recording.started", Some("take"))]);
        settle(&mut take).await;
        let (_, mut late) = host.rooms.join(1);
        assert_eq!(read_shown(&mut late), []);
    }

    async fn expect_bridged(missing: usize) {
        let resumed = 5000 + missing;
        let host = Host::create();
        let mut older = host.start("older");
        older.write(0, 0, vec![0.9; 20_000]);
        settle(&mut older).await;
        let mut take = host.start("take");

        sing(&take, 0..5000);
        sing(&take, resumed..15_000);
        settle(&mut take).await;

        let heard = host.heard();
        assert_eq!(heard.len(), 1, "the take should stay one piece");
        let (start, samples) = &heard[0];
        assert_eq!(*start, 0);
        assert_eq!(samples.len(), 15_000);
        assert_eq!(samples[FADE..5000], stored(&voice(FADE..5000)));
        let fading = 15_000 - FADE;
        assert_eq!(samples[resumed..fading], stored(&voice(resumed..fading)));
        let step = samples[4999..=resumed]
            .windows(2)
            .map(|pair| pair[0].abs_diff(pair[1]))
            .max();
        assert!(step <= Some(400), "{missing} frames: a step of {step:?}");
    }

    #[tokio::test]
    async fn crosses_a_gap_without_a_step_or_the_voice_of_an_older_take() {
        for missing in [1, 128, 6000] {
            expect_bridged(missing).await;
        }
    }

    fn sing_from(take: &HostedTake, start_frame: u32, samples: &[f32]) {
        for (index, packet) in samples.chunks(PACKET_FRAMES).enumerate() {
            let offset = u32::try_from(index * PACKET_FRAMES).expect("the offset should fit");
            take.write(start_frame, offset, packet.to_vec());
        }
    }

    fn lay(host: &Host, frames: usize) -> Vec<i16> {
        let mut laid = vec![0_i16; frames];
        let pieces = host.pieces();
        let base = pieces
            .iter()
            .filter(|piece| piece.layer == RecordingLayer::Base);
        let fresh = pieces
            .iter()
            .filter(|piece| piece.layer == RecordingLayer::Fresh);
        for piece in base.chain(fresh) {
            let samples = host.read(&piece.blob_id);
            let start = usize::try_from(piece.song_start_frame)
                .expect("a piece should start inside the song");
            let end = (start + samples.len()).min(frames);
            laid[start..end].copy_from_slice(&samples[..end - start]);
        }
        laid
    }

    #[tokio::test]
    async fn ends_a_take_stopped_over_an_earlier_take_where_stop_was_heard() {
        let host = Host::create();
        let mut first = host.start("first");
        sing_from(&first, 0, &voice(0..4_000));
        assert_eq!(settle(&mut first).await, SAVED);
        set_fresh_applied(&host.storage, (1, 1), true)
            .await
            .expect("the first take should be applied");
        let mut second = host.start("second");
        let mut sung = voice(1_000..4_000);
        sung[1_000..].fill(0.0);
        sing_from(&second, 1_000, &sung);
        second.finish_at(Some(TakeTap {
            start_frame: 1_000,
            offset: 1_000,
        }));
        wait_until("the take should end", || has_ended(&second)).await;
        assert_eq!(second.state(), SAVED);

        let laid = lay(&host, 4_000);
        let earlier = stored(&voice(0..4_000));
        for frame in 1_500..3_500 {
            assert!(
                laid[frame].abs_diff(earlier[frame]) <= 2,
                "the earlier take should sound on at {frame}"
            );
        }
    }

    #[tokio::test]
    async fn keeps_a_minute_sung_while_an_earlier_save_goes_on() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let saving = host.rooms.begin_edit(1).expect("the room should be free");
        let mut take = host.start("take");

        sing(&take, 0..60 * SAMPLE_RATE);
        sleep(Duration::from_millis(200)).await;

        assert_eq!(take.unstored_frames(), 60 * SAMPLE_RATE as u64);
        assert_eq!(take.state(), TakeState::Opening);
        assert_eq!(read_shown(&mut page), []);
        host.rooms.end_session(1, saving);
        assert_eq!(settle(&mut take).await, SAVED);
        let sung = voice(0..60 * SAMPLE_RATE);
        assert_eq!(host.heard(), [(0, stored(&sung))]);
        assert_eq!(live_sound(&read_shown(&mut page)), sung);
    }

    #[tokio::test]
    async fn shows_a_try_of_a_loop_and_stores_nothing() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let shown = ShownTake::create(Arc::clone(&host.rooms), 1, "try".to_owned());

        shown.show(0, 0, voice(0..1000));
        shown.show(0, 2000, voice(2000..3000));

        let live = |offset, frames| Shown::Live("try".to_owned(), offset, voice(frames));
        let expected = [live(0, 0..1000), live(2000, 2000..3000)];
        assert_eq!(read_shown(&mut page), expected);
        assert!(is_free(&host), "a try takes no room");
        assert_eq!(host.pieces(), []);
    }

    #[tokio::test]
    async fn shows_what_was_held_on_both_sides_of_a_break_in_its_place() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let saving = host.rooms.begin_edit(1).expect("the room should be free");
        let mut take = host.start("take");
        sing(&take, 0..1000);
        sing(&take, 2000..3000);

        host.rooms.end_session(1, saving);
        assert_eq!(settle(&mut take).await, SAVED);

        let mut shown = read_shown(&mut page);
        shown.retain(|item| matches!(item, Shown::Live(..)));
        let live = |offset, frames| Shown::Live("take".to_owned(), offset, voice(frames));
        assert_eq!(shown, [live(0, 0..1000), live(2000, 2000..3000)]);
    }

    #[tokio::test]
    async fn takes_every_take_begun_right_after_the_last_one() {
        const TAKES: usize = 20;
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);

        let takes: Vec<HostedTake> = (0..TAKES)
            .map(|index| {
                let mut take = host.start(&index.to_string());
                sing(&take, 0..1000 + index);
                take.finish();
                take
            })
            .collect();
        wait_until("every take should end", || takes.iter().all(has_ended)).await;

        let states: Vec<TakeState> = takes.iter().map(HostedTake::state).collect();
        assert_eq!(states, [SAVED; TAKES]);
        let heard = host.heard();
        let last = 1000 + TAKES - 1;
        assert_eq!(heard.len(), 1, "the last take should lie whole on top");
        let (start, samples) = &heard[0];
        assert_eq!((*start, samples.len()), (0, last));
        assert_eq!(
            samples[FADE..last - FADE],
            stored(&voice(FADE..last - FADE))
        );
        let names: Vec<String> = (0..TAKES).map(|index| index.to_string()).collect();
        expect_one_after_another(&read_shown(&mut page), &names);
    }

    fn expect_one_after_another(shown: &[Shown], takes: &[String]) {
        let order: Vec<(&str, Option<&str>)> = events_of(shown)
            .into_iter()
            .filter(|(_, take)| take.is_some())
            .collect();
        let expected: Vec<(&str, Option<&str>)> = takes
            .iter()
            .flat_map(|name| {
                [
                    ("recording.started", Some(name.as_str())),
                    ("recording.finished", Some(name.as_str())),
                ]
            })
            .collect();
        assert_eq!(order, expected);
    }

    #[tokio::test]
    async fn lays_the_later_take_on_top_when_two_wait_for_one_save() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let saving = host.rooms.begin_edit(1).expect("the room should be free");
        let mut first = host.start("first");
        first.write(0, 0, vec![0.25; 1000]);
        first.finish();
        sleep(SAVE_POLL * 3 / 5).await;
        let mut second = host.start("second");
        second.write(0, 0, vec![0.5; 1000]);
        second.finish();
        sleep(SAVE_POLL * 3 / 5).await;

        host.rooms.end_session(1, saving);
        wait_for(&first, SAVED).await;
        wait_for(&second, SAVED).await;

        let heard = host.heard();
        assert_eq!(heard.len(), 1, "the later take should lie whole on top");
        let (start, samples) = &heard[0];
        assert_eq!((*start, samples.len()), (0, 1000));
        assert_eq!(samples[FADE..1000 - FADE], stored(&[0.5; 1000 - 2 * FADE]));
        expect_one_after_another(
            &read_shown(&mut page),
            &["first".to_owned(), "second".to_owned()],
        );
    }

    async fn begin_beside(host: &Host) -> bool {
        let singer = host.rooms.name_member();
        loop {
            match host.rooms.begin_session(1, singer) {
                Begin::Started => return true,
                Begin::Saving => sleep(Duration::from_millis(1)).await,
                Begin::Busy => return false,
            }
        }
    }

    fn is_free(host: &Host) -> bool {
        let begun = host.rooms.begin_edit(1);
        if let Some(editor) = begun {
            host.rooms.end_session(1, editor);
        }
        begun.is_some()
    }

    #[tokio::test]
    async fn lets_a_page_wait_for_its_save_from_the_moment_it_is_finished() {
        let host = Host::create();
        let mut take = host.start("take");
        wait_for(&take, TakeState::Recording).await;
        sing(&take, 0..1000);

        take.finish();

        assert!(begin_beside(&host).await, "the page should wait");
        assert_eq!(host.heard(), [(0, stored(&voice(0..1000)))]);
        wait_for(&take, SAVED).await;
    }

    #[tokio::test]
    async fn lets_a_page_wait_for_a_take_finished_before_it_was_opened() {
        let host = Host::create();
        let obstacle = host.refuse_folders();
        let saving = host.rooms.begin_edit(1).expect("the room should be free");
        let mut take = host.start("take");
        sing(&take, 0..1000);
        take.finish();

        host.rooms.end_session(1, saving);
        wait_until("the take should begin", || !is_free(&host)).await;

        assert_eq!(take.state(), TakeState::Opening);
        let singer = host.rooms.name_member();
        assert_eq!(host.rooms.begin_session(1, singer), Begin::Saving);
        remove_file(obstacle).expect("the obstacle should go");
        assert!(begin_beside(&host).await, "the page should wait");
        assert_eq!(host.heard(), [(0, stored(&voice(0..1000)))]);
        wait_for(&take, SAVED).await;
    }

    #[tokio::test]
    async fn refuses_a_take_while_a_page_records() {
        let host = Host::create();
        let (singer, mut page) = host.rooms.join(1);
        assert_eq!(host.rooms.begin_session(1, singer), Begin::Started);
        let mut take = host.start("take");
        sing(&take, 0..1000);

        assert_eq!(
            settle(&mut take).await,
            TakeState::Refused(TakeRefusal::Busy)
        );
        assert_eq!(read_shown(&mut page), []);
    }

    #[tokio::test]
    async fn waits_for_a_page_that_began_to_record_after_the_save_it_waited_for() {
        let host = Host::create();
        let (singer, _page) = host.rooms.join(1);
        let saving = host.rooms.begin_edit(1).expect("the room should be free");
        let mut take = host.start("take");
        sing(&take, 0..1000);
        sleep(Duration::from_millis(100)).await;

        host.rooms.end_session(1, saving);
        assert_eq!(host.rooms.begin_session(1, singer), Begin::Started);
        sleep(Duration::from_millis(200)).await;

        assert_eq!(take.state(), TakeState::Opening);
        host.rooms.end_session(1, singer);
        assert_eq!(settle(&mut take).await, SAVED);
    }

    #[tokio::test]
    async fn opens_a_take_once_the_disk_takes_its_folder() {
        let host = Host::create();
        let obstacle = host.refuse_folders();
        let mut take = host.start("take");

        sing(&take, 0..10_000);
        sleep(Duration::from_millis(600)).await;

        assert_eq!(take.state(), TakeState::Opening);
        remove_file(obstacle).expect("the obstacle should go");
        assert_eq!(settle(&mut take).await, SAVED);
        assert_eq!(host.heard(), [(0, stored(&voice(0..10_000)))]);
    }

    #[tokio::test(start_paused = true)]
    async fn says_that_nothing_is_kept_of_a_take_the_disk_never_took() {
        let host = Host::create();
        let obstacle = host.refuse_folders();
        let mut take = host.start("take");
        sing(&take, 0..10_000);

        let state = settle(&mut take).await;

        assert_eq!(
            state,
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Nothing,
                missing_frames: 10_000,
                fault: Some(StorageFault::Failed),
            })
        );
        remove_file(obstacle).expect("the obstacle should go");
        let mut next = host.start("next");
        sing(&next, 0..1000);
        assert_eq!(settle(&mut next).await, SAVED);
    }

    #[tokio::test]
    async fn stores_what_the_disk_refused_once_it_takes_it_again() {
        let host = Host::create();
        let mut take = host.start("take");
        wait_for(&take, TakeState::Recording).await;
        let obstacle = host.refuse_writes();

        sing(&take, 0..3 * STORED_FRAMES);
        sleep(Duration::from_millis(600)).await;

        assert_eq!(take.unstored_frames(), 3 * STORED_FRAMES as u64);
        remove_dir(obstacle).expect("the obstacle should go");
        assert_eq!(settle(&mut take).await, SAVED);
        assert_eq!(host.heard(), [(0, stored(&voice(0..3 * STORED_FRAMES)))]);
    }

    async fn store_a_part(host: &Host, take: &HostedTake) -> (usize, PathBuf) {
        const SUNG: usize = STORED_FRAMES + PACKET_FRAMES;
        sing(take, 0..SUNG);
        wait_until("the first chunk should be stored", || {
            take.unstored_frames() < STORED_FRAMES as u64
        })
        .await;
        let kept = SUNG - usize::try_from(take.unstored_frames()).expect("the count should fit");
        let obstacle = host.refuse_writes();
        sing(take, SUNG..4 * STORED_FRAMES);
        (kept, obstacle)
    }

    async fn give_the_disk_back_when_the_take_gives_up(
        take: &HostedTake,
        obstacle: PathBuf,
    ) -> Instant {
        let save = Arc::clone(&take.progress.save_gate).write_owned().await;
        wait_for(take, TakeState::Saving).await;
        remove_dir(&obstacle).expect("the obstacle should go");
        wait_until("the obstacle should be gone", || {
            symlink_metadata(&obstacle).is_err_and(|error| error.kind() == ErrorKind::NotFound)
        })
        .await;
        drop(save);
        Instant::now()
    }

    #[tokio::test(start_paused = true)]
    async fn saves_what_it_stored_before_the_disk_refused_the_rest() {
        let host = Host::create();
        let take = host.start("take");
        let (kept, obstacle) = store_a_part(&host, &take).await;
        let refused = Instant::now();

        let given_back = give_the_disk_back_when_the_take_gives_up(&take, obstacle).await;
        wait_until("the take should end", || has_ended(&take)).await;

        let held = given_back - refused;
        assert!(held >= STORE_LIMIT, "it gave up after {held:?}");
        assert_eq!(
            take.state(),
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Recording,
                missing_frames: (4 * STORED_FRAMES - kept) as u64,
                fault: Some(StorageFault::Failed),
            })
        );
        assert_eq!(host.heard(), [(0, stored(&voice(0..kept)))]);
    }

    async fn lose_a_take_from_its_first_chunk(host: &Host) {
        let mut take = host.start("take");
        wait_for(&take, TakeState::Recording).await;
        host.refuse_writes();
        sing(&take, 0..STORED_FRAMES);
        take.finish();

        while !has_ended(&take) {
            advance(Duration::from_millis(1)).await;
        }

        assert_eq!(
            take.state(),
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Nothing,
                missing_frames: STORED_FRAMES as u64,
                fault: Some(StorageFault::Failed),
            })
        );
        assert_eq!(host.pieces().len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn counts_a_take_whose_first_chunk_the_disk_never_took_as_missing() {
        lose_a_take_from_its_first_chunk(&Host::create()).await;
    }

    #[tokio::test(start_paused = true)]
    async fn counts_a_take_the_disk_never_took_as_missing_beside_one_that_waits() {
        let host = Host::create();
        let mut left = host.start("left");
        sing(&left, 0..STORED_FRAMES);
        host.workspace.seed(REFUSE_PIECES);
        settle(&mut left).await;

        lose_a_take_from_its_first_chunk(&host).await;
    }

    #[tokio::test]
    async fn keeps_what_it_stored_for_the_next_start_when_the_host_closes() {
        let host = Host::create();
        let take = host.start("take");
        let (kept, obstacle) = store_a_part(&host, &take).await;

        timeout(STORE_LIMIT / 2, host.rooms.close())
            .await
            .expect("the host should not wait for the disk");

        assert_eq!(
            take.state(),
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Unsaved,
                missing_frames: (4 * STORED_FRAMES - kept) as u64,
                fault: Some(StorageFault::Failed),
            })
        );
        assert_eq!(host.pieces().len(), 0);
        remove_dir(obstacle).expect("the obstacle should go");
        recover_takes(&host.storage).await;
        assert_eq!(host.heard(), [(0, stored(&voice(0..kept)))]);
    }

    #[tokio::test]
    async fn saves_a_take_that_was_left_before_the_next_one() {
        let host = Host::create();
        let mut left = host.start("left");
        sing(&left, 0..10_000);
        host.workspace.seed(REFUSE_PIECES);

        let state = settle(&mut left).await;

        assert_eq!(
            state,
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Unsaved,
                missing_frames: 0,
                fault: Some(StorageFault::Failed),
            })
        );
        collect(&host.storage, Duration::ZERO)
            .await
            .expect("the collector should run");
        host.workspace.seed(TAKE_PIECES);
        let mut next = host.start("next");
        next.write(20_000, 0, voice(0..5000));
        assert_eq!(settle(&mut next).await, SAVED);
        let layers: Vec<(RecordingLayer, i64, Vec<i16>)> = host
            .pieces()
            .iter()
            .map(|piece| {
                (
                    piece.layer,
                    piece.song_start_frame,
                    host.read(&piece.blob_id),
                )
            })
            .collect();
        assert_eq!(
            layers,
            [
                (RecordingLayer::Base, 0, stored(&voice(0..10_000))),
                (RecordingLayer::Fresh, 20_000, stored(&voice(0..5000))),
            ]
        );
    }

    #[tokio::test]
    async fn saves_a_running_take_before_the_host_closes() {
        let host = Host::create();
        let take = host.start("take");
        sing(&take, 0..10_000);

        host.rooms.close().await;

        assert_eq!(take.state(), SAVED);
        assert_eq!(host.heard(), [(0, stored(&voice(0..10_000)))]);
    }

    #[tokio::test]
    async fn saves_a_take_its_owner_dropped() {
        let host = Host::create();
        let take = host.start("take");
        sing(&take, 0..10_000);

        drop(take);

        wait_until("the take should be saved", || !host.pieces().is_empty()).await;
        assert_eq!(host.heard(), [(0, stored(&voice(0..10_000)))]);
    }

    #[tokio::test]
    async fn holds_no_more_than_its_share_for_a_page_that_does_not_read() {
        let host = Host::create();
        let (_, mut page) = host.rooms.join(1);
        let mut take = host.start("take");
        wait_for(&take, TakeState::Recording).await;

        sing(&take, 0..(LIVE_PACKETS + 100) * PACKET_FRAMES);
        let held = read_shown(&mut page);
        sing(&take, 0..PACKET_FRAMES);
        let next = read_shown(&mut page);

        assert_eq!(live_sound(&held), voice(0..LIVE_PACKETS * PACKET_FRAMES));
        assert_eq!(live_sound(&next), voice(0..PACKET_FRAMES));
        settle(&mut take).await;
        assert_eq!(
            events_of(&read_shown(&mut page)).last(),
            Some(&("recording.list", None))
        );
    }

    #[tokio::test]
    async fn keeps_beside_each_run_on_the_speaker_the_song_it_played_and_nothing_for_headphones() {
        let host = Host::create();
        let mut speaker = host.start_on_the_speaker("speaker");
        sing_on_the_speaker(&speaker, 0, 0..10_000);
        sing_on_the_speaker(&speaker, 96_000, 0..5_000);
        assert_eq!(settle(&mut speaker).await, SAVED);
        let mut headphones = host.start("headphones");
        sing_on_the_speaker(&headphones, 200_000, 0..5_000);
        assert_eq!(settle(&mut headphones).await, SAVED);
        collect(&host.storage, Duration::ZERO)
            .await
            .expect("the collector should run");

        let runs = host.runs();
        let places: Vec<(RecordingLayer, i64, i64)> = runs
            .iter()
            .map(|run| {
                let piece = &run.piece;
                (piece.layer, piece.song_start_frame, piece.frame_count)
            })
            .collect();
        assert_eq!(
            places,
            [
                (RecordingLayer::Base, 0, 10_000),
                (RecordingLayer::Base, 96_000, 5_000)
            ]
        );
        for (run, frames) in runs.iter().zip([10_000, 5_000]) {
            assert!(run.piece.song_reaches_microphone);
            assert_eq!(host.read(&run.piece.blob_id), stored(&voice(0..frames)));
            assert_eq!(host.read(&run.played_blob_id), stored(&song(0..frames)));
        }
    }

    #[tokio::test]
    async fn forgets_the_song_beside_a_take_once_a_later_one_on_the_speaker_covers_it() {
        let host = Host::create();
        let mut first = host.start_on_the_speaker("first");
        sing_on_the_speaker(&first, 10_000, 0..10_000);
        assert_eq!(settle(&mut first).await, SAVED);
        let covered = host.runs();
        let mut over = host.start_on_the_speaker("over");
        sing_on_the_speaker(&over, 0, 0..30_000);
        assert_eq!(settle(&mut over).await, SAVED);
        assert_eq!(host.runs().len(), 2);

        let mut later = host.start("later");
        sing(&later, 0..1_000);
        later.write(200_000, 0, voice(0..5_000));
        assert_eq!(settle(&mut later).await, SAVED);
        collect(&host.storage, Duration::ZERO)
            .await
            .expect("the collector should run");

        let starts: Vec<i64> = host
            .runs()
            .iter()
            .map(|run| run.piece.song_start_frame)
            .collect();
        assert_eq!(starts, [0]);
        let gone = &covered[0];
        assert!(!host.has_blob(&gone.piece.blob_id));
        assert!(!host.has_blob(&gone.played_blob_id));
    }

    #[tokio::test]
    async fn saves_beside_a_left_take_on_the_speaker_the_song_it_played() {
        let host = Host::create();
        let mut left = host.start_on_the_speaker("left");
        sing_on_the_speaker(&left, 0, 0..10_000);
        host.workspace.seed(REFUSE_PIECES);
        assert!(matches!(
            settle(&mut left).await,
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Unsaved,
                ..
            })
        ));
        collect(&host.storage, Duration::ZERO)
            .await
            .expect("the collector should run");
        host.workspace.seed(TAKE_PIECES);

        let mut next = host.start("next");
        next.write(20_000, 0, voice(0..5000));
        assert_eq!(settle(&mut next).await, SAVED);

        let runs = host.runs();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].piece.song_start_frame, 0);
        assert_eq!(host.read(&runs[0].piece.blob_id), stored(&voice(0..10_000)));
        assert_eq!(host.read(&runs[0].played_blob_id), stored(&song(0..10_000)));
    }

    const CLEAN_FRAMES: usize = 3 * SAMPLE_RATE;
    const EDGE: usize = SAMPLE_RATE / 2;

    #[expect(
        clippy::cast_precision_loss,
        reason = "the fixture is far shorter than 2^24 frames"
    )]
    fn seconds(frame: usize) -> f32 {
        frame as f32 / SAMPLE_RATE as f32
    }

    fn tone(frame: usize, hertz: f32) -> f32 {
        libm::sinf(std::f32::consts::TAU * hertz * seconds(frame))
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the noise keeps 24 bits of the hash"
    )]
    fn hiss(frame: usize, seed: u64) -> f32 {
        let mut mixed = u64::try_from(frame)
            .unwrap_or(0)
            .wrapping_add(seed << 32)
            .wrapping_mul(0x9E37_79B9_7F4A_7C15);
        mixed = (mixed ^ (mixed >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        (mixed >> 40) as f32 / (1 << 23) as f32 - 1.0
    }

    fn played(frame: usize, lead: f32) -> [f32; 2] {
        let melody = lead * 0.15 * (tone(frame, 523.0) + 0.5 * tone(frame, 1046.0));
        let left = 0.1 * (tone(frame, 220.0) + 0.8 * tone(frame, 277.0)) + 0.04 * hiss(frame, 1);
        let right = 0.1 * (tone(frame, 330.0) + 0.7 * tone(frame, 440.0)) + 0.04 * hiss(frame, 2);
        [left + melody, right + melody]
    }

    fn played_song(frames: usize, lead: impl Fn(usize) -> f32) -> Vec<[f32; 2]> {
        (0..frames)
            .map(|frame| played(frame, lead(frame)))
            .collect()
    }

    fn through_the_room(song: &[[f32; 2]]) -> Vec<f32> {
        let at = |frame: usize, late: usize, channel: usize| {
            frame
                .checked_sub(late)
                .map_or(0.0, |earlier| song[earlier][channel])
        };
        (0..song.len())
            .map(|frame| {
                0.35 * at(frame, 40, 0) + 0.25 * at(frame, 55, 1) + 0.1 * at(frame, 900, 0)
                    - 0.05 * at(frame, 2_100, 1)
            })
            .collect()
    }

    fn sung_voice(frames: Range<usize>) -> Vec<f32> {
        frames
            .map(|frame| {
                let phrase = if seconds(frame) % 1.5 < 1.0 { 0.2 } else { 0.0 };
                phrase * (tone(frame, 392.0) + 0.5 * tone(frame, 784.0))
            })
            .collect()
    }

    fn sing_with_the_song(take: &HostedTake, start_frame: u32, song: &[[f32; 2]], voice: &[f32]) {
        let heard = through_the_room(song);
        for offset in (0..song.len()).step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(song.len());
            let at = u32::try_from(offset).expect("the offset should fit");
            take.write_played(start_frame, at, song[offset..end].concat());
            let microphone = (offset..end)
                .map(|frame| voice[frame] + heard[frame])
                .collect();
            take.write(start_frame, at, microphone);
        }
    }

    fn microphone(song: &[[f32; 2]], voice: &[f32]) -> Vec<i16> {
        let heard: Vec<f32> = through_the_room(song)
            .iter()
            .zip(voice)
            .map(|(echo, voiced)| echo + voiced)
            .collect();
        stored(&heard)
    }

    fn song_left(cleaned: &[i16], voice: &[f32], song: &[[f32; 2]], frames: Range<usize>) -> f64 {
        let heard = stored(&through_the_room(song));
        let voiced = stored(voice);
        let power = |samples: &mut dyn Iterator<Item = f64>| {
            samples.map(|sample| sample * sample).sum::<f64>()
        };
        let left = power(
            &mut frames
                .clone()
                .map(|frame| f64::from(cleaned[frame]) - f64::from(voiced[frame])),
        );
        let echo = power(&mut frames.map(|frame| f64::from(heard[frame])));
        10.0 * libm::log10(left / echo)
    }

    #[tokio::test]
    async fn takes_the_song_out_of_a_take_on_the_speaker_and_keeps_the_take_as_sung() {
        let host = Host::create();
        host.clean();
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("speaker");
        sing_with_the_song(&take, 0, &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        host.cleaned().await;

        let heard = host.heard();
        assert_eq!(heard.len(), 1);
        let left = song_left(&heard[0].1, &voice, &song, EDGE..CLEAN_FRAMES - EDGE);
        assert!(left < -40.0, "the song left is {left:.1} dB");
        let runs = host.runs();
        assert_eq!(host.read(&runs[0].piece.blob_id), microphone(&song, &voice));
    }

    #[tokio::test]
    async fn keeps_the_path_found_in_a_take_on_the_speaker_for_the_next_one() {
        let host = Host::create();
        host.clean();
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut first = host.start_on_the_speaker("first");
        sing_with_the_song(&first, 0, &song, &voice);
        assert_eq!(settle(&mut first).await, SAVED);
        host.cleaned().await;
        let found = host
            .speaker_path()
            .expect("the first take should leave its path");
        let bytes = std::fs::read(blob_path(&host.storage.blobs_path, &found))
            .expect("the path should be kept as a blob");
        assert!(SpeakerPath::from_bytes(&bytes).is_some());

        let mut next = host.start_on_the_speaker("next");
        sing_with_the_song(&next, 0, &song, &voice);
        assert_eq!(settle(&mut next).await, SAVED);
        host.cleaned().await;

        let kept = host
            .speaker_path()
            .expect("the next take should leave its path");
        assert_ne!(kept, found);
        let left = song_left(&host.heard()[0].1, &voice, &song, EDGE..CLEAN_FRAMES - EDGE);
        assert!(left < -40.0, "the song left is {left:.1} dB");
    }

    #[tokio::test]
    async fn cleans_the_half_sung_on_the_speaker_and_keeps_the_half_in_headphones_as_sung() {
        let host = Host::create();
        host.clean();
        let half = CLEAN_FRAMES / 2;
        let song = played_song(half, |_| 1.0);
        let voice = sung_voice(0..half);
        let mut speaker = host.start_on_the_speaker("speaker");
        sing_with_the_song(&speaker, 0, &song, &voice);
        assert_eq!(settle(&mut speaker).await, SAVED);
        let mut headphones = host.start("headphones");
        let start = u32::try_from(half).expect("the half should fit");
        for offset in (0..half).step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(half);
            let at = u32::try_from(offset).expect("the offset should fit");
            headphones.write(start, at, voice[offset..end].to_vec());
        }
        assert_eq!(settle(&mut headphones).await, SAVED);
        host.cleaned().await;

        let pieces = host.pieces();
        let read = |from: usize| {
            let piece = pieces
                .iter()
                .find(|piece| piece.song_start_frame == i64::try_from(from).unwrap_or(-1))
                .expect("each half should sound");
            host.read(&piece.blob_id)
        };
        let left = song_left(&read(0), &voice, &song, EDGE..half - EDGE);
        assert!(left < -40.0, "the song left on the speaker is {left:.1} dB");
        assert_eq!(read(half), stored(&voice));
    }

    #[tokio::test]
    async fn takes_out_the_song_as_the_speaker_played_it_while_its_lead_was_moved() {
        let host = Host::create();
        host.clean();
        let half = CLEAN_FRAMES / 2;
        let song = played_song(CLEAN_FRAMES, |frame| if frame < half { 1.0 } else { 0.25 });
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("moved");
        sing_with_the_song(&take, 0, &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        host.cleaned().await;

        let cleaned = &host.heard()[0].1;
        for frames in [EDGE..half - EDGE, half + EDGE..CLEAN_FRAMES - EDGE] {
            let left = song_left(cleaned, &voice, &song, frames.clone());
            assert!(
                left < -40.0,
                "the song left over {frames:?} is {left:.1} dB"
            );
        }
    }

    #[tokio::test]
    async fn starts_the_next_take_at_once_while_the_take_on_the_speaker_is_still_cleaned() {
        let host = Host::create();
        host.clean();
        let turn = host.rooms.cleaning().take_turn().await;
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let singing = sung_voice(0..CLEAN_FRAMES);
        let mut speaker = host.start_on_the_speaker("speaker");
        sing_with_the_song(&speaker, 0, &song, &singing);
        speaker.finish();
        let mut next = host.start("next");
        wait_for(&next, TakeState::Recording).await;
        wait_for(&speaker, SAVED).await;
        assert!(host.runs().iter().all(|run| !run.cleaned));
        assert_eq!(host.heard()[0].1, microphone(&song, &singing));
        let after = u32::try_from(CLEAN_FRAMES).expect("the end of the take should fit");
        let next_voice = voice(0..SAMPLE_RATE);
        sing_from(&next, after, &next_voice);
        assert_eq!(settle(&mut next).await, SAVED);
        drop(turn);
        host.cleaned().await;

        let laid = lay(&host, CLEAN_FRAMES + SAMPLE_RATE);
        let left = song_left(&laid, &singing, &song, EDGE..CLEAN_FRAMES - EDGE);
        assert!(left < -40.0, "the song left is {left:.1} dB");
        assert_eq!(
            laid[CLEAN_FRAMES + EDGE..CLEAN_FRAMES + SAMPLE_RATE],
            stored(&next_voice[EDGE..])
        );
    }

    #[tokio::test]
    async fn cleans_a_take_on_the_speaker_left_as_sung_when_the_host_starts_again() {
        let host = Host::create();
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("speaker");
        sing_with_the_song(&take, 0, &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        assert!(host.runs().iter().all(|run| !run.cleaned));
        assert_eq!(host.heard()[0].1, microphone(&song, &voice));

        host.clean();
        host.cleaned().await;

        let left = song_left(&host.heard()[0].1, &voice, &song, EDGE..CLEAN_FRAMES - EDGE);
        assert!(left < -40.0, "the song left is {left:.1} dB");
    }

    #[tokio::test]
    async fn keeps_a_take_sung_over_the_one_on_the_speaker_as_it_was_while_that_is_cleaned() {
        let host = Host::create();
        host.clean();
        let turn = host.rooms.cleaning().take_turn().await;
        let from = CLEAN_FRAMES / 2 - SAMPLE_RATE / 4;
        let to = from + SAMPLE_RATE / 2;
        let margin = SAMPLE_RATE / 20;
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let singing = sung_voice(0..CLEAN_FRAMES);
        let mut speaker = host.start_on_the_speaker("speaker");
        sing_with_the_song(&speaker, 0, &song, &singing);
        assert_eq!(settle(&mut speaker).await, SAVED);
        let over = voice(0..to - from);
        let mut headphones = host.start("headphones");
        sing_from(
            &headphones,
            u32::try_from(from).expect("the middle of the take should fit"),
            &over,
        );
        assert_eq!(settle(&mut headphones).await, SAVED);
        drop(turn);
        host.cleaned().await;

        let laid = lay(&host, CLEAN_FRAMES);
        for frames in [EDGE..from - margin, to + margin..CLEAN_FRAMES - EDGE] {
            let left = song_left(&laid, &singing, &song, frames.clone());
            assert!(
                left < -40.0,
                "the song left over {frames:?} is {left:.1} dB"
            );
        }
        assert_eq!(
            laid[from + margin..to - margin],
            stored(&over[margin..to - from - margin])
        );
    }

    #[tokio::test]
    async fn cleans_an_undone_take_on_the_speaker_so_that_redo_brings_it_back_cleaned() {
        let host = Host::create();
        host.clean();
        let turn = host.rooms.cleaning().take_turn().await;
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("speaker");
        sing_with_the_song(&take, 0, &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        set_fresh_applied(&host.storage, (1, 1), false)
            .await
            .expect("the take should be undone");
        drop(turn);
        host.cleaned().await;
        set_fresh_applied(&host.storage, (1, 1), true)
            .await
            .expect("the take should be redone");

        let left = song_left(&host.heard()[0].1, &voice, &song, EDGE..CLEAN_FRAMES - EDGE);
        assert!(left < -40.0, "the song left is {left:.1} dB");
    }

    #[derive(Default)]
    struct HalfVoice {
        calls: AtomicUsize,
        refused: Option<fn(usize) -> bool>,
        gate: Option<Arc<Semaphore>>,
    }

    impl HalfVoice {
        fn gated() -> (Arc<Self>, Arc<Semaphore>) {
            let gate = Arc::new(Semaphore::new(0));
            let separator = Arc::new(Self {
                gate: Some(Arc::clone(&gate)),
                ..Self::default()
            });
            (separator, gate)
        }

        async fn pass(&self) -> Result<(), BoxedError> {
            let call = self.calls.fetch_add(1, Ordering::AcqRel);
            if let Some(gate) = &self.gate {
                gate.acquire()
                    .await
                    .expect("the gate should stay open")
                    .forget();
            }
            if self.refused.is_some_and(|refused| refused(call)) {
                return Err("the executor refused".into());
            }
            Ok(())
        }

        async fn answer(
            &self,
            take: TakeSound<'_>,
            separated: Separated,
        ) -> Result<(), BoxedError> {
            for (index, run) in take.runs.iter().enumerate() {
                self.pass().await?;
                separated.send((index, halved(run)))?;
            }
            Ok(())
        }
    }

    impl Separator for HalfVoice {
        fn separate<'a>(
            &'a self,
            _area: &'a Path,
            take: TakeSound<'a>,
            separated: Separated,
        ) -> Separation<'a> {
            Box::pin(self.answer(take, separated))
        }
    }

    fn halved(samples: &[i16]) -> Vec<i16> {
        samples.iter().map(|sample| sample / 2).collect()
    }

    fn far() -> u32 {
        u32::try_from(2 * CLEAN_FRAMES).expect("the start should fit")
    }

    async fn cleaned_take(host: &Host) -> Vec<i16> {
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("speaker");
        sing_with_the_song(&take, 0, &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        host.cleaned().await;
        host.heard()[0].1.clone()
    }

    async fn cleaned_runs(host: &Host) -> Vec<(i64, Vec<i16>)> {
        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start_on_the_speaker("speaker");
        sing_with_the_song(&take, 0, &song, &voice);
        sing_with_the_song(&take, far(), &song, &voice);
        assert_eq!(settle(&mut take).await, SAVED);
        host.cleaned().await;
        host.heard()
    }

    async fn asked(host: &Host, voice: bool) {
        assert!(host.rooms.voices().switch_later((1, 1), voice));
        wait_until("the switch should end", || {
            !host.rooms.voices().is_working(1)
        })
        .await;
    }

    #[tokio::test]
    async fn shows_the_separated_voice_of_the_last_take_and_goes_back_to_the_cleaned_one() {
        let host = Host::create();
        host.clean();
        let separator = Arc::new(HalfVoice::default());
        spawn_voices(
            &host.rooms,
            &host.storage,
            Arc::clone(&separator) as Arc<dyn Separator>,
        );
        let cleaned = cleaned_take(&host).await;

        asked(&host, true).await;
        assert_eq!(host.heard()[0].1, halved(&cleaned));
        let run = host.runs().remove(0);
        assert!(run.voice_shown);
        let voice_id = run.voice_blob_id.expect("the voice should be kept");
        assert_eq!(host.read(&voice_id), halved(&cleaned));

        asked(&host, false).await;
        assert_eq!(host.heard()[0].1, cleaned);
        assert!(!host.runs()[0].voice_shown);
        asked(&host, true).await;
        assert_eq!(host.heard()[0].1, halved(&cleaned));
        assert_eq!(
            separator.calls.load(Ordering::Acquire),
            1,
            "the kept voice is used again"
        );
        assert_eq!(host.runs()[0].voice_blob_id, Some(voice_id));
    }

    #[tokio::test]
    async fn redoes_the_take_in_the_version_it_showed_when_undone() {
        let host = Host::create();
        host.clean();
        spawn_voices(&host.rooms, &host.storage, Arc::new(HalfVoice::default()));
        let cleaned = cleaned_take(&host).await;
        asked(&host, true).await;

        set_fresh_applied(&host.storage, (1, 1), false)
            .await
            .expect("the take should be undone");
        asked(&host, false).await;
        set_fresh_applied(&host.storage, (1, 1), true)
            .await
            .expect("the take should be redone");

        assert_eq!(host.heard()[0].1, halved(&cleaned));
        assert!(host.runs()[0].voice_shown);
    }

    #[tokio::test]
    async fn keeps_the_cleaned_take_when_the_separation_fails() {
        let host = Host::create();
        host.clean();
        let refusing = HalfVoice {
            refused: Some(|_| true),
            ..HalfVoice::default()
        };
        spawn_voices(&host.rooms, &host.storage, Arc::new(refusing));
        let cleaned = cleaned_take(&host).await;

        asked(&host, true).await;

        assert_eq!(host.heard()[0].1, cleaned);
        let runs = host.runs();
        assert!(
            runs.iter()
                .all(|run| !run.voice_shown && run.voice_blob_id.is_none())
        );
    }

    #[tokio::test]
    async fn offers_no_voice_for_a_take_in_the_headphones() {
        let host = Host::create();
        host.clean();
        let separator = Arc::new(HalfVoice::default());
        spawn_voices(
            &host.rooms,
            &host.storage,
            Arc::clone(&separator) as Arc<dyn Separator>,
        );
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut take = host.start("headphones");
        for offset in (0..CLEAN_FRAMES).step_by(PACKET_FRAMES) {
            let end = (offset + PACKET_FRAMES).min(CLEAN_FRAMES);
            let at = u32::try_from(offset).expect("the offset should fit");
            take.write(0, at, voice[offset..end].to_vec());
        }
        assert_eq!(settle(&mut take).await, SAVED);
        host.cleaned().await;
        let heard = host.heard();

        asked(&host, true).await;

        assert_eq!(host.heard(), heard);
        assert_eq!(separator.calls.load(Ordering::Acquire), 0);
    }

    #[tokio::test]
    async fn keeps_the_voice_of_each_run_it_separated_when_a_later_one_fails() {
        let host = Host::create();
        host.clean();
        let separator = Arc::new(HalfVoice {
            refused: Some(|call| call == 1),
            ..HalfVoice::default()
        });
        spawn_voices(
            &host.rooms,
            &host.storage,
            Arc::clone(&separator) as Arc<dyn Separator>,
        );
        let cleaned = cleaned_runs(&host).await;
        assert_eq!(cleaned.len(), 2);

        asked(&host, true).await;
        let runs = host.runs();
        assert!(runs[0].voice_blob_id.is_some());
        assert!(runs[1].voice_blob_id.is_none());
        assert!(runs.iter().all(|run| !run.voice_shown));
        assert_eq!(host.heard(), cleaned);

        asked(&host, true).await;
        assert_eq!(separator.calls.load(Ordering::Acquire), 3);
        assert!(host.runs().iter().all(|run| run.voice_shown));
        let voiced: Vec<(i64, Vec<i16>)> = cleaned
            .iter()
            .map(|(start, samples)| (*start, halved(samples)))
            .collect();
        assert_eq!(host.heard(), voiced);
    }

    #[tokio::test]
    async fn shows_the_voice_asked_before_an_undo_once_the_take_is_redone() {
        let host = Host::create();
        host.clean();
        let (separator, gate) = HalfVoice::gated();
        spawn_voices(
            &host.rooms,
            &host.storage,
            Arc::clone(&separator) as Arc<dyn Separator>,
        );
        let cleaned = cleaned_take(&host).await;
        assert!(host.rooms.voices().switch_later((1, 1), true));
        wait_until("the separation should start", || {
            separator.calls.load(Ordering::Acquire) > 0
        })
        .await;

        set_fresh_applied(&host.storage, (1, 1), false)
            .await
            .expect("the take should be undone");
        gate.add_permits(1);
        wait_until("the switch should end", || {
            !host.rooms.voices().is_working(1)
        })
        .await;
        set_fresh_applied(&host.storage, (1, 1), true)
            .await
            .expect("the take should be redone");

        assert_eq!(host.heard()[0].1, halved(&cleaned));
        assert!(host.runs()[0].voice_shown);
    }

    #[tokio::test]
    async fn cleans_a_new_take_while_the_last_one_waits_for_its_voice() {
        let host = Host::create();
        host.clean();
        let (separator, gate) = HalfVoice::gated();
        spawn_voices(
            &host.rooms,
            &host.storage,
            Arc::clone(&separator) as Arc<dyn Separator>,
        );
        cleaned_take(&host).await;
        assert!(host.rooms.voices().switch_later((1, 1), true));
        wait_until("the separation should start", || {
            separator.calls.load(Ordering::Acquire) > 0
        })
        .await;

        let song = played_song(CLEAN_FRAMES, |_| 1.0);
        let voice = sung_voice(0..CLEAN_FRAMES);
        let mut next = host.start_on_the_speaker("next");
        sing_with_the_song(&next, far(), &song, &voice);
        assert_eq!(settle(&mut next).await, SAVED);
        host.cleaned().await;

        gate.add_permits(1);
        wait_until("the switch should end", || {
            !host.rooms.voices().is_working(1)
        })
        .await;
        assert!(host.runs().iter().all(|run| !run.voice_shown));
    }
}
