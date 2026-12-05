use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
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

use crate::realtime::{
    Take,
    channel::{HEARTBEAT, Heartbeat},
    events,
};

pub(crate) type MemberId = u64;

const PARKING_WINDOW: Duration = Duration::from_secs(10);
pub(crate) const LIVE_PACKETS: usize = 1024;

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

struct Parked {
    take: Take,
    member: MemberId,
    released: oneshot::Sender<()>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Begin {
    Started,
    Saving,
    Busy,
}

struct Room {
    members: HashMap<MemberId, Member>,
    session_owner: Option<MemberId>,
    saving: bool,
    parked: Option<Parked>,
}

impl Room {
    fn create() -> Self {
        Self {
            members: HashMap::new(),
            session_owner: None,
            saving: false,
            parked: None,
        }
    }

    fn release(&mut self, matches: impl FnOnce(&Parked) -> bool) -> Option<(MemberId, Take)> {
        let parked = self.parked.take_if(|parked| matches(parked))?;
        drop(parked.released);
        Some((parked.member, parked.take))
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
    next_member: AtomicU64,
    closing: watch::Sender<bool>,
    live: watch::Sender<usize>,
    heartbeat: Heartbeat,
    parking_window: Duration,
}

pub(crate) struct Live(Arc<Rooms>);

impl Drop for Live {
    fn drop(&mut self) {
        self.0.live.send_modify(|count| *count -= 1);
    }
}

impl Rooms {
    pub(crate) fn create() -> Self {
        Self::with_timing(HEARTBEAT, PARKING_WINDOW)
    }

    pub(crate) fn with_timing(heartbeat: Heartbeat, parking_window: Duration) -> Self {
        Self {
            projects: Mutex::new(HashMap::new()),
            turns: Mutex::new(HashMap::new()),
            next_member: AtomicU64::new(0),
            closing: watch::Sender::new(false),
            live: watch::Sender::new(0),
            heartbeat,
            parking_window,
        }
    }

    pub(crate) const fn heartbeat(&self) -> Heartbeat {
        self.heartbeat
    }

    pub(crate) const fn parking_window(&self) -> Duration {
        self.parking_window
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
        self.lock()
            .entry(project_id)
            .or_insert_with(Room::create)
            .members
            .insert(member, Member { outgoing, live });
        (member, receiver)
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
        self.begin(project_id, member, false)
    }

    pub(crate) fn begin_saving(&self, project_id: i64, member: MemberId) -> Begin {
        self.begin(project_id, member, true)
    }

    pub(crate) fn begin_edit(&self, project_id: i64) -> Option<MemberId> {
        let editor = self.name_member();
        (self.begin_saving(project_id, editor) == Begin::Started).then_some(editor)
    }

    fn begin(&self, project_id: i64, member: MemberId, saving: bool) -> Begin {
        let mut projects = self.lock();
        let room = projects.entry(project_id).or_insert_with(Room::create);
        match room.session_owner {
            Some(_) if room.saving => Begin::Saving,
            Some(_) => Begin::Busy,
            None => {
                room.session_owner = Some(member);
                room.saving = saving;
                Begin::Started
            }
        }
    }

    pub(crate) fn save_session(&self, project_id: i64, member: MemberId) {
        self.in_room(project_id, |room| {
            if room.session_owner == Some(member) {
                room.saving = true;
            }
        });
    }

    pub(crate) fn end_session(&self, project_id: i64, member: MemberId) {
        let mut projects = self.lock();
        let Some(room) = projects.get_mut(&project_id) else {
            return;
        };
        if room.session_owner == Some(member) {
            room.session_owner = None;
            room.saving = false;
        }
        forget_idle_room(&mut projects, project_id);
    }

    pub(super) fn park(
        &self,
        project_id: i64,
        member: MemberId,
        take: Take,
    ) -> oneshot::Receiver<()> {
        let (released, receiver) = oneshot::channel();
        self.lock()
            .entry(project_id)
            .or_insert_with(Room::create)
            .parked = Some(Parked {
            take,
            member,
            released,
        });
        receiver
    }

    pub(super) fn resume(
        &self,
        project_id: i64,
        session_id: &str,
        member: MemberId,
    ) -> Option<Take> {
        self.with_room(project_id, |room| {
            let (_, take) = room.release(|parked| parked.take.id == session_id)?;
            room.session_owner = Some(member);
            Some(take)
        })
        .flatten()
    }

    pub(super) fn claim_parked(&self, project_id: i64) -> Option<(MemberId, Take)> {
        self.with_room(project_id, |room| room.release(|_| true))
            .flatten()
    }

    pub(super) fn unpark(&self, project_id: i64, member: MemberId) -> Option<Take> {
        self.with_room(project_id, |room| {
            room.release(|parked| parked.member == member)
        })
        .flatten()
        .map(|(_, take)| take)
    }

    #[cfg(test)]
    pub(crate) fn has_members(&self, project_id: i64) -> bool {
        self.with_room(project_id, |room| !room.members.is_empty())
            .unwrap_or(false)
    }

    #[cfg(test)]
    pub(crate) fn holds_parked_take(&self, project_id: i64) -> bool {
        self.with_room(project_id, |room| room.parked.is_some())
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
        .is_some_and(|room| room.members.is_empty() && room.session_owner.is_none());
    if idle {
        projects.remove(&project_id);
    }
}
