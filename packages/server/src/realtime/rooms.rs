use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use axum::extract::ws::Message;
use serde_json::Value;
use tokio::sync::{
    OwnedSemaphorePermit, Semaphore,
    mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    oneshot::{self, error::TryRecvError},
    watch,
};
use tokio::time::Instant;

use crate::realtime::{
    Take,
    channel::{HEARTBEAT, Heartbeat},
    cleaning::Cleaning,
    cut::CutTakes,
    events,
    running::RunningTake,
};

pub(crate) type MemberId = u64;

const PARKING_WINDOW: Duration = Duration::from_secs(60);
const TAKE_HOLD: Duration = Duration::from_secs(10);
pub(crate) const LIVE_PACKETS: usize = 1024;

#[derive(Clone, Copy)]
pub(crate) struct Timing {
    pub(crate) heartbeat: Heartbeat,
    pub(crate) parking_window: Duration,
    pub(crate) hold: Duration,
}

pub(crate) const TIMING: Timing = Timing {
    heartbeat: HEARTBEAT,
    parking_window: PARKING_WINDOW,
    hold: TAKE_HOLD,
};

pub(crate) struct Outgoing {
    pub(crate) message: Message,
    pub(crate) place: Option<OwnedSemaphorePermit>,
}

struct Member {
    outgoing: UnboundedSender<Outgoing>,
    live: Arc<Semaphore>,
}

impl Member {
    fn send(&self, message: Message) {
        let _ = self.outgoing.send(Outgoing {
            message,
            place: None,
        });
    }

    fn show(&self, message: Message) {
        if let Ok(place) = Arc::clone(&self.live).try_acquire_owned() {
            let _ = self.outgoing.send(Outgoing {
                message,
                place: Some(place),
            });
        }
    }
}

pub(crate) struct Turn {
    previous: Option<oneshot::Receiver<()>>,
    next: oneshot::Sender<()>,
}

impl Turn {
    pub(crate) async fn come(&mut self) -> bool {
        match self.previous.take() {
            Some(previous) => {
                let _ = previous.await;
                true
            }
            None => false,
        }
    }

    pub(crate) fn pass(self) {
        let _ = self.next.send(());
    }
}

enum Stage {
    Opening,
    Page {
        take_id: String,
    },
    Host {
        running: Arc<RunningTake>,
    },
    Parked {
        take: Box<Take>,
        dropped: Instant,
        _released: oneshot::Sender<()>,
    },
    Saving,
}

struct Writer {
    owner: MemberId,
    stage: Stage,
}

pub(super) enum Resumption {
    Taken(Box<Take>),
    Held,
    Hosted(Value),
    Gone,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Begin {
    Started,
    Saving,
    Held,
    Busy,
}

struct Room {
    members: HashMap<MemberId, Member>,
    writer: Option<Writer>,
}

impl Room {
    fn create() -> Self {
        Self {
            members: HashMap::new(),
            writer: None,
        }
    }

    fn run(&mut self, stage: Stage) {
        if let Some(writer) = &mut self.writer
            && matches!(writer.stage, Stage::Opening)
        {
            writer.stage = stage;
        }
    }

    fn resume(&mut self, take_id: &str, member: MemberId) -> Resumption {
        match &self.writer {
            Some(Writer {
                owner,
                stage: Stage::Page { take_id: running },
            }) if running == take_id => {
                self.members.remove(owner);
                return Resumption::Held;
            }
            Some(Writer {
                stage: Stage::Host { running },
                ..
            }) if running.id() == take_id => {
                return Resumption::Hosted(events::recording_started(&running.start()));
            }
            _ => {}
        }
        let Some((_, take)) = self.release(|_, take, _| take.running.id() == take_id) else {
            return Resumption::Gone;
        };
        self.writer = Some(Writer {
            owner: member,
            stage: Stage::Page {
                take_id: take_id.to_owned(),
            },
        });
        Resumption::Taken(take)
    }

    fn release(
        &mut self,
        matches: impl FnOnce(MemberId, &Take, Instant) -> bool,
    ) -> Option<(MemberId, Box<Take>)> {
        match self.writer.take() {
            Some(Writer {
                owner,
                stage: Stage::Parked { take, dropped, .. },
            }) if matches(owner, &take, dropped) => {
                self.writer = Some(Writer {
                    owner,
                    stage: Stage::Saving,
                });
                Some((owner, take))
            }
            writer => {
                self.writer = writer;
                None
            }
        }
    }

    fn send_to(&self, member: MemberId, event: &Value) {
        if let Some(receiver) = self.members.get(&member) {
            receiver.send(events::text(event));
        }
    }

    fn broadcast_event(&self, event: &Value) {
        let message = events::text(event);
        for member in self.members.values() {
            member.send(message.clone());
        }
    }

    fn show_live(&self, message: &Message) {
        for member in self.members.values() {
            member.show(message.clone());
        }
    }
}

pub(crate) struct Rooms {
    projects: Mutex<HashMap<i64, Room>>,
    turns: Mutex<HashMap<i64, oneshot::Receiver<()>>>,
    running: Mutex<HashMap<String, Weak<RunningTake>>>,
    next_member: AtomicU64,
    closing: watch::Sender<bool>,
    live: watch::Sender<usize>,
    timing: Timing,
    cut: CutTakes,
    cleaning: Cleaning,
}

pub(crate) struct Live(Arc<Rooms>);

impl Drop for Live {
    fn drop(&mut self) {
        self.0.live.send_modify(|count| *count -= 1);
    }
}

impl Rooms {
    pub(crate) fn create() -> Self {
        Self::with_timing(TIMING)
    }

    pub(crate) fn with_timing(timing: Timing) -> Self {
        Self {
            projects: Mutex::new(HashMap::new()),
            turns: Mutex::new(HashMap::new()),
            running: Mutex::new(HashMap::new()),
            next_member: AtomicU64::new(0),
            closing: watch::Sender::new(false),
            live: watch::Sender::new(0),
            timing,
            cut: CutTakes::default(),
            cleaning: Cleaning::default(),
        }
    }

    pub(crate) const fn cleaning(&self) -> &Cleaning {
        &self.cleaning
    }

    pub(crate) const fn heartbeat(&self) -> Heartbeat {
        self.timing.heartbeat
    }

    pub(crate) const fn parking_window(&self) -> Duration {
        self.timing.parking_window
    }

    pub(crate) fn enter(self: &Arc<Self>) -> Live {
        self.live.send_modify(|count| *count += 1);
        Live(Arc::clone(self))
    }

    pub(crate) fn closing(&self) -> watch::Receiver<bool> {
        self.closing.subscribe()
    }

    pub(crate) fn is_closing(&self) -> bool {
        *self.closing.borrow()
    }

    pub(crate) async fn close(&self) {
        self.closing.send_replace(true);
        let mut live = self.live.subscribe();
        let _ = live.wait_for(|count| *count == 0).await;
    }

    pub(crate) fn name_member(&self) -> MemberId {
        self.next_member.fetch_add(1, Ordering::Relaxed)
    }

    pub(crate) fn join(&self, project_id: i64) -> (MemberId, UnboundedReceiver<Outgoing>) {
        let member = self.name_member();
        let (outgoing, receiver) = unbounded_channel();
        let live = Arc::new(Semaphore::new(LIVE_PACKETS));
        let mut projects = self.lock();
        let room = projects.entry(project_id).or_insert_with(Room::create);
        room.members.insert(member, Member { outgoing, live });
        if let Some(Writer {
            stage: Stage::Host { running },
            ..
        }) = &room.writer
        {
            room.send_to(member, &events::recording_started(&running.start()));
        }
        drop(projects);
        (member, receiver)
    }

    pub(super) fn follow_take(&self, running: &Arc<RunningTake>) {
        let mut followed = lock(&self.running);
        followed.retain(|_, take| take.strong_count() > 0);
        followed.insert(running.id().to_owned(), Arc::downgrade(running));
    }

    pub(super) fn running_take(
        &self,
        owner: (i64, i64),
        take_id: &str,
    ) -> Option<Arc<RunningTake>> {
        lock(&self.running)
            .get(take_id)
            .and_then(Weak::upgrade)
            .filter(|take| take.owner() == owner)
    }

    pub(super) fn run_page_take(&self, member: MemberId, running: &Arc<RunningTake>) {
        self.follow_take(running);
        self.in_room(running.project_id, |room| {
            room.run(Stage::Page {
                take_id: running.id().to_owned(),
            });
            room.send_to(member, &events::recording_started(&running.start()));
        });
    }

    pub(super) fn run_hosted_take(&self, running: &Arc<RunningTake>) {
        self.in_room(running.project_id, |room| {
            room.broadcast_event(&events::recording_started(&running.start()));
            room.run(Stage::Host {
                running: Arc::clone(running),
            });
        });
    }

    pub(crate) fn queue_take(&self, project_id: i64) -> Turn {
        let (next, passed) = oneshot::channel();
        let mut turns = lock(&self.turns);
        turns.retain(|_, last| last.try_recv() == Err(TryRecvError::Empty));
        let previous = turns.insert(project_id, passed);
        Turn { previous, next }
    }

    pub(crate) fn leave(&self, project_id: i64, member: MemberId) {
        let mut projects = self.lock();
        let Some(room) = projects.get_mut(&project_id) else {
            return;
        };
        room.members.remove(&member);
        forget_idle_room(&mut projects, project_id);
    }

    pub(crate) fn send_to(&self, project_id: i64, member: MemberId, event: &Value) {
        self.in_room(project_id, |room| room.send_to(member, event));
    }

    pub(crate) fn broadcast_event(&self, project_id: i64, event: &Value) {
        self.in_room(project_id, |room| room.broadcast_event(event));
    }

    pub(crate) fn show_live(&self, project_id: i64, packet: Vec<u8>) {
        let message = Message::Binary(packet.into());
        self.in_room(project_id, |room| room.show_live(&message));
    }

    pub(crate) fn begin_session(&self, project_id: i64, member: MemberId) -> Begin {
        self.begin(project_id, member, Stage::Opening)
    }

    pub(crate) fn begin_edit(&self, project_id: i64) -> Option<MemberId> {
        let editor = self.name_member();
        (self.begin(project_id, editor, Stage::Saving) == Begin::Started).then_some(editor)
    }

    fn begin(&self, project_id: i64, owner: MemberId, stage: Stage) -> Begin {
        let mut projects = self.lock();
        let room = projects.entry(project_id).or_insert_with(Room::create);
        match &room.writer {
            Some(Writer {
                stage: Stage::Saving,
                ..
            }) => Begin::Saving,
            Some(Writer {
                stage: Stage::Parked { .. },
                ..
            }) => Begin::Held,
            Some(_) => Begin::Busy,
            None => {
                room.writer = Some(Writer { owner, stage });
                Begin::Started
            }
        }
    }

    pub(crate) fn save_session(&self, project_id: i64, member: MemberId) {
        self.in_room(project_id, |room| {
            if let Some(writer) = &mut room.writer
                && writer.owner == member
            {
                writer.stage = Stage::Saving;
            }
        });
    }

    pub(crate) fn end_session(&self, project_id: i64, member: MemberId) {
        let mut projects = self.lock();
        let Some(room) = projects.get_mut(&project_id) else {
            return;
        };
        room.writer.take_if(|writer| writer.owner == member);
        forget_idle_room(&mut projects, project_id);
    }

    pub(super) fn park(
        &self,
        (project_id, owner): (i64, MemberId),
        take: Take,
        dropped: Instant,
    ) -> oneshot::Receiver<()> {
        let (released, receiver) = oneshot::channel();
        let stage = Stage::Parked {
            take: Box::new(take),
            dropped,
            _released: released,
        };
        self.lock()
            .entry(project_id)
            .or_insert_with(Room::create)
            .writer = Some(Writer { owner, stage });
        receiver
    }

    pub(super) fn resume(&self, project_id: i64, take_id: &str, member: MemberId) -> Resumption {
        self.with_room(project_id, |room| room.resume(take_id, member))
            .unwrap_or(Resumption::Gone)
    }

    pub(super) fn claim_parked(&self, project_id: i64) -> Option<(MemberId, Box<Take>)> {
        let hold = self.timing.hold;
        self.with_room(project_id, |room| {
            room.release(|_, _, dropped| dropped.elapsed() >= hold)
        })
        .flatten()
    }

    pub(super) fn unpark(&self, project_id: i64, member: MemberId) -> Option<Box<Take>> {
        self.with_room(project_id, |room| {
            room.release(|owner, _, _| owner == member)
        })
        .flatten()
        .map(|(_, take)| take)
    }

    pub(crate) async fn remember_cut(&self, work_path: &Path, take_id: &str) {
        self.cut.remember(work_path, take_id).await;
    }

    pub(super) async fn was_cut(&self, work_path: &Path, take_id: &str) -> bool {
        self.cut.holds(work_path, take_id).await
    }

    #[cfg(test)]
    pub(crate) fn has_members(&self, project_id: i64) -> bool {
        self.with_room(project_id, |room| !room.members.is_empty())
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn holds_parked_take(&self, project_id: i64) -> bool {
        self.with_room(project_id, |room| {
            matches!(
                room.writer,
                Some(Writer {
                    stage: Stage::Parked { .. },
                    ..
                })
            )
        })
        .unwrap_or(false)
    }

    fn with_room<Value>(
        &self,
        project_id: i64,
        run: impl FnOnce(&mut Room) -> Value,
    ) -> Option<Value> {
        self.lock().get_mut(&project_id).map(run)
    }

    fn in_room(&self, project_id: i64, run: impl FnOnce(&mut Room)) {
        if let Some(room) = self.lock().get_mut(&project_id) {
            run(room);
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<i64, Room>> {
        lock(&self.projects)
    }
}

fn lock<Value>(shared: &Mutex<Value>) -> MutexGuard<'_, Value> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

fn forget_idle_room(projects: &mut HashMap<i64, Room>, project_id: i64) {
    let idle = projects
        .get(&project_id)
        .is_some_and(|room| room.members.is_empty() && room.writer.is_none());
    if idle {
        projects.remove(&project_id);
    }
}
