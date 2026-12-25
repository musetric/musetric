use std::{
    collections::{HashMap, HashSet},
    fmt::{self, Display, Formatter},
    future::Future,
    panic::AssertUnwindSafe,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use futures_util::FutureExt;
use musetric_db::{
    BoxedError, PendingJob, ProcessingStep, Reader, StepState, StepStatus, StepUpdate, Writer,
};
use tokio::{
    sync::{Notify, broadcast},
    task::spawn_blocking,
    time::sleep,
};

use crate::summary::{
    ActiveStep, ParkedStep, Processing, StepPhase, StepWait, StepWaiting, build_processing,
};

const EVENT_CAPACITY: usize = 64;
const ATTACH_LIMIT: u32 = 5;
const DEVICE_LOSS_LIMIT: u32 = 2;
const IDLE_BEATS: u32 = 10;
const QUEUE_ORDER: [ProcessingStep; 6] = [
    ProcessingStep::Transcription,
    ProcessingStep::LeadPitch,
    ProcessingStep::Rhythm,
    ProcessingStep::Key,
    ProcessingStep::Chords,
    ProcessingStep::Separation,
];

pub type StepReport = dyn Fn(StepPhase) + Send + Sync;

pub enum StepAnswer {
    Finished,
    Failed(String),
    Waiting(StepWaiting),
    Cancelled,
}

impl Display for StepAnswer {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
        match self {
            Self::Finished => formatter.write_str("is done"),
            Self::Failed(message) => write!(formatter, "failed ({message})"),
            Self::Waiting(reason) => write!(formatter, "waits ({})", reason.name()),
            Self::Cancelled => formatter.write_str("was stopped"),
        }
    }
}

pub type StepOutcome<'a> = Pin<Box<dyn Future<Output = StepAnswer> + Send + 'a>>;

pub trait StepRunner: Send + Sync {
    fn run<'a>(&'a self, job: &'a PendingJob, report: &'a StepReport) -> StepOutcome<'a>;

    fn hindrance(&self) -> Option<StepWaiting> {
        None
    }

    fn try_now(&self) {}

    fn rest(&self) {}
}

#[derive(Clone, Debug)]
pub struct StatusEvent {
    pub project_id: i64,
    pub processing: Processing,
}

pub struct QueueOptions {
    pub reader: Arc<Reader>,
    pub writer: Arc<Writer>,
    pub runner: Arc<dyn StepRunner>,
    pub interval: Duration,
    pub idle_limit: Duration,
}

struct Running {
    states: Vec<StepState>,
    step: ActiveStep,
    activity: Instant,
    generation: Option<u32>,
    saved: bool,
}

pub struct Queue {
    reader: Arc<Reader>,
    writer: Arc<Writer>,
    runner: Arc<dyn StepRunner>,
    interval: Duration,
    idle_limit: Duration,
    running: Mutex<Option<Running>>,
    parked: Mutex<HashMap<(i64, ProcessingStep), Parked>>,
    events: broadcast::Sender<StatusEvent>,
    wake: Notify,
    cancel: Notify,
    cancelled: Mutex<HashSet<i64>>,
    worked: AtomicBool,
}

fn read_pending(reader: &Reader) -> Result<Option<PendingJob>, BoxedError> {
    if reader.processing_paused()? {
        return Ok(None);
    }
    let mut chosen: Option<(usize, PendingJob)> = None;
    for (rank, step) in QUEUE_ORDER.into_iter().enumerate() {
        let Some(pending) = reader.pending_job(step)? else {
            continue;
        };
        let better = chosen
            .as_ref()
            .is_none_or(|(kept_rank, kept)| (pending.position, rank) < (kept.position, *kept_rank));
        if better {
            chosen = Some((rank, pending));
        }
    }
    Ok(chosen.map(|(_, pending)| pending))
}

fn panic_message(panic: &(dyn std::any::Any + Send)) -> String {
    let text = panic
        .downcast_ref::<&str>()
        .map(|value| (*value).to_owned())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".to_owned());
    format!("The step panicked: {text}")
}

fn stuck_message(idle_limit: Duration) -> String {
    format!(
        "The step made no progress for {} seconds",
        idle_limit.as_secs()
    )
}

fn attach_message(reason: StepWaiting, attempts: u32) -> String {
    if reason == StepWaiting::DeviceLost {
        return format!(
            "This step stopped {attempts} times in a row before it saved any progress, \
             the last time because the GPU stopped. \
             The device may lack the memory or the speed it needs."
        );
    }
    format!(
        "This step stopped {attempts} times in a row before it saved any progress. \
         The device may lack the memory it needs."
    )
}

#[derive(Clone, Copy, Default)]
struct StopsInARow {
    all: u32,
    lost_devices: u32,
}

impl StopsInARow {
    fn count(self, reason: StepWaiting, saved: bool) -> Self {
        let before = if saved { Self::default() } else { self };
        Self {
            all: before.all
                + u32::from(matches!(
                    reason,
                    StepWaiting::Lost | StepWaiting::DeviceLost
                )),
            lost_devices: before.lost_devices + u32::from(reason == StepWaiting::DeviceLost),
        }
    }

    fn exhausted(self) -> bool {
        self.all >= ATTACH_LIMIT || self.lost_devices >= DEVICE_LOSS_LIMIT
    }
}

struct Parked {
    stops: StopsInARow,
    wait: Option<StepWait>,
}

impl Queue {
    #[must_use]
    pub fn create(options: QueueOptions) -> Arc<Self> {
        let (events, _) = broadcast::channel(EVENT_CAPACITY);
        Arc::new(Self {
            reader: options.reader,
            writer: options.writer,
            runner: options.runner,
            interval: options.interval,
            idle_limit: options.idle_limit,
            running: Mutex::new(None),
            parked: Mutex::new(HashMap::new()),
            events,
            wake: Notify::new(),
            cancel: Notify::new(),
            cancelled: Mutex::new(HashSet::new()),
            worked: AtomicBool::new(false),
        })
    }

    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<StatusEvent> {
        self.events.subscribe()
    }

    pub fn wake(&self) {
        self.runner.try_now();
        self.wake.notify_one();
    }

    pub fn retry(&self, project_id: i64, step: ProcessingStep) {
        self.unpark(project_id, step);
        self.wake();
    }

    pub async fn has_work(&self) -> bool {
        let running = self.running.lock().is_ok_and(|running| running.is_some());
        running || self.next_job().await.is_some()
    }

    pub fn pause_changed(&self) {
        if let Ok(mut parked) = self.parked.lock() {
            for found in parked.values_mut() {
                found.wait = None;
            }
        }
        self.cancel.notify_one();
        self.wake.notify_one();
    }

    pub fn cancel_project(&self, project_id: i64) {
        if let Ok(mut cancelled) = self.cancelled.lock() {
            cancelled.insert(project_id);
        }
        self.cancel.notify_one();
    }

    pub async fn processing(&self, project_id: i64) -> Result<Processing, BoxedError> {
        let states = self.read_states(project_id).await?;
        self.summarize(project_id, &states)
    }

    pub fn summarize(
        &self,
        project_id: i64,
        states: &[StepState],
    ) -> Result<Processing, BoxedError> {
        let guard = self.running.lock().map_err(|_| "the queue is poisoned")?;
        let active = guard
            .as_ref()
            .map(|running| &running.step)
            .filter(|step| step.project_id == project_id);
        let parked = self.parked_step(project_id);
        Ok(build_processing(states, active, parked.as_ref()))
    }

    pub fn spawn(self: &Arc<Self>) {
        let queue = Arc::clone(self);
        tokio::spawn(queue.work());
    }

    pub async fn drain(self: &Arc<Self>) {
        let mut attempted = Vec::new();
        while let Some(job) = self.next_job().await {
            let attempt = (job.project_id, job.step);
            if attempted.contains(&attempt) {
                return;
            }
            attempted.push(attempt);
            if !self.run_job(job).await {
                return;
            }
        }
    }

    async fn rest_when_idle(self: &Arc<Self>) {
        if !self.worked.swap(false, Ordering::Relaxed) {
            return;
        }
        if self.next_job().await.is_none() {
            self.runner.rest();
            return;
        }
        self.worked.store(true, Ordering::Relaxed);
    }

    async fn work(self: Arc<Self>) {
        loop {
            self.drain().await;
            self.rest_when_idle().await;
            tokio::select! {
                () = self.wake.notified() => {}
                () = sleep(self.interval) => {}
            }
        }
    }

    async fn next_job(&self) -> Option<PendingJob> {
        let reader = Arc::clone(&self.reader);
        spawn_blocking(move || read_pending(&reader))
            .await
            .ok()?
            .ok()?
    }

    fn still_waits(&self, job: &PendingJob) -> bool {
        let Some(hindrance) = self.runner.hindrance() else {
            return false;
        };
        self.parked.lock().is_ok_and(|parked| {
            parked
                .get(&(job.project_id, job.step))
                .and_then(|found| found.wait.as_ref())
                .is_some_and(|wait| wait.reason.name() == hindrance.name())
        })
    }

    async fn run_job(self: &Arc<Self>, job: PendingJob) -> bool {
        if self.still_waits(&job) {
            return false;
        }
        self.worked.store(true, Ordering::Relaxed);
        let project_id = job.project_id;
        let step = job.step;
        if !self.start(&job).await {
            return false;
        }
        self.publish(project_id).await;
        log::info!("the step {} of the song {project_id} starts", step.name());
        let started = Instant::now();
        let queue = Arc::clone(self);
        let report = move |phase| queue.report(phase);
        let answer = self.execute(&job, &report).await;
        log::info!(
            "the step {} of the song {project_id} {answer} after {} s",
            step.name(),
            started.elapsed().as_secs()
        );
        self.settle(project_id, step, &answer).await;
        if let Ok(mut running) = self.running.lock() {
            *running = None;
        }
        self.publish(project_id).await;
        !matches!(answer, StepAnswer::Waiting(_) | StepAnswer::Cancelled)
    }

    fn resolve(
        &self,
        project_id: i64,
        step: ProcessingStep,
        answer: &StepAnswer,
    ) -> (StepStatus, Option<String>) {
        match answer {
            StepAnswer::Finished => {
                self.unpark(project_id, step);
                (StepStatus::Done, None)
            }
            StepAnswer::Failed(message) => {
                self.unpark(project_id, step);
                (StepStatus::Failed, Some(message.clone()))
            }
            StepAnswer::Cancelled => {
                self.set_aside(project_id, step);
                (StepStatus::Pending, None)
            }
            StepAnswer::Waiting(reason) => self.park(project_id, step, *reason),
        }
    }

    fn park(
        &self,
        project_id: i64,
        step: ProcessingStep,
        reason: StepWaiting,
    ) -> (StepStatus, Option<String>) {
        let saved = self.checkpoint_was_saved();
        let Ok(mut parked) = self.parked.lock() else {
            return (StepStatus::Pending, None);
        };
        let stops = parked
            .get(&(project_id, step))
            .map_or_default(|found| found.stops)
            .count(reason, saved);
        if stops.exhausted() {
            parked.remove(&(project_id, step));
            return (StepStatus::Failed, Some(attach_message(reason, stops.all)));
        }
        let wait = Some(StepWait {
            reason,
            attempt: stops.all,
            limit: (reason == StepWaiting::Lost && !saved).then_some(ATTACH_LIMIT),
            download: None,
        });
        parked.insert((project_id, step), Parked { stops, wait });
        (StepStatus::Pending, None)
    }

    fn set_aside(&self, project_id: i64, step: ProcessingStep) {
        let saved = self.checkpoint_was_saved();
        let Ok(mut parked) = self.parked.lock() else {
            return;
        };
        if saved {
            parked.remove(&(project_id, step));
        } else if let Some(found) = parked.get_mut(&(project_id, step)) {
            found.wait = None;
        }
    }

    fn unpark(&self, project_id: i64, step: ProcessingStep) {
        if let Ok(mut parked) = self.parked.lock() {
            parked.remove(&(project_id, step));
        }
    }

    fn parked_step(&self, project_id: i64) -> Option<ParkedStep> {
        let parked = self.parked.lock().ok()?;
        parked
            .iter()
            .filter(|((owner, _), _)| *owner == project_id)
            .find_map(|((_, step), found)| {
                Some(ParkedStep {
                    step: *step,
                    wait: found.wait.clone()?,
                })
            })
    }

    async fn checkpoint_saved(&self, project_id: i64, step: ProcessingStep) -> bool {
        let Some(started) = self
            .running
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|running| running.generation))
        else {
            return false;
        };
        let now = self.read_generation(project_id, step).await.ok().flatten();
        now.is_some_and(|current| started.is_none_or(|first| current > first))
    }

    fn checkpoint_was_saved(&self) -> bool {
        self.running
            .lock()
            .is_ok_and(|guard| guard.as_ref().is_some_and(|running| running.saved))
    }

    async fn settle(&self, project_id: i64, step: ProcessingStep, answer: &StepAnswer) {
        if matches!(answer, StepAnswer::Waiting(_) | StepAnswer::Cancelled) {
            let saved = self.checkpoint_saved(project_id, step).await;
            if let Ok(mut guard) = self.running.lock()
                && let Some(running) = guard.as_mut()
            {
                running.saved = saved;
            }
        }
        let (status, error) = self.resolve(project_id, step, answer);
        self.persist(StepUpdate {
            project_id,
            step,
            status,
            error,
            required: StepStatus::Processing,
            attempt_id: None,
        })
        .await;
        if let Ok(mut cancelled) = self.cancelled.lock() {
            cancelled.remove(&project_id);
        }
    }

    async fn execute(&self, job: &PendingJob, report: &StepReport) -> StepAnswer {
        let run = AssertUnwindSafe(self.runner.run(job, report)).catch_unwind();
        tokio::pin!(run);
        let beat = self.idle_limit / IDLE_BEATS;
        let mut idle_beats = 0;
        loop {
            tokio::select! {
                answered = &mut run => {
                    return answered
                        .unwrap_or_else(|panic| StepAnswer::Failed(panic_message(&*panic)));
                }
                () = self.cancel.notified() => {
                    if self.project_cancelled(job.project_id) {
                        return StepAnswer::Cancelled;
                    }
                    match self.paused(job.project_id).await {
                        Ok(true) => return StepAnswer::Cancelled,
                        Ok(false) => {}
                        Err(error) => return StepAnswer::Failed(error.to_string()),
                    }
                }
                () = sleep(beat) => {
                    let idle = self.idle_for().is_none_or(|elapsed| elapsed >= beat);
                    idle_beats = if idle { idle_beats + 1 } else { 0 };
                    if idle_beats == IDLE_BEATS {
                        return StepAnswer::Failed(stuck_message(self.idle_limit));
                    }
                }
            }
        }
    }

    async fn paused(&self, project_id: i64) -> Result<bool, BoxedError> {
        let reader = Arc::clone(&self.reader);
        spawn_blocking(
            move || Ok(reader.processing_paused()? || reader.project_paused(project_id)?),
        )
        .await?
    }

    fn project_cancelled(&self, project_id: i64) -> bool {
        self.cancelled
            .lock()
            .is_ok_and(|guard| guard.contains(&project_id))
    }

    fn idle_for(&self) -> Option<Duration> {
        self.running
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|running| running.activity.elapsed()))
    }

    async fn start(&self, job: &PendingJob) -> bool {
        let attempt_id = format!(
            "{}-{}",
            job.project_id,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let claimed = self
            .write_status(StepUpdate {
                project_id: job.project_id,
                step: job.step,
                status: StepStatus::Processing,
                error: None,
                required: StepStatus::Pending,
                attempt_id: Some(attempt_id),
            })
            .await;
        if !claimed.unwrap_or(false) {
            return false;
        }
        let Ok(states) = self.read_states(job.project_id).await else {
            self.persist(StepUpdate {
                project_id: job.project_id,
                step: job.step,
                status: StepStatus::Pending,
                error: None,
                required: StepStatus::Processing,
                attempt_id: None,
            })
            .await;
            return false;
        };
        let generation = self
            .read_generation(job.project_id, job.step)
            .await
            .ok()
            .flatten();
        let Ok(mut running) = self.running.lock() else {
            return false;
        };
        *running = Some(Running {
            states,
            step: ActiveStep {
                step: job.step,
                project_id: job.project_id,
                phase: StepPhase::Preparing { download: None },
            },
            activity: Instant::now(),
            generation,
            saved: false,
        });
        true
    }

    fn report(&self, phase: StepPhase) {
        let Ok(mut guard) = self.running.lock() else {
            return;
        };
        let Some(running) = guard.as_mut() else {
            return;
        };
        running.activity = Instant::now();
        running.step.phase = phase;
        let parked = self.parked_step(running.step.project_id);
        let processing = build_processing(&running.states, Some(&running.step), parked.as_ref());
        let _ = self.events.send(StatusEvent {
            project_id: running.step.project_id,
            processing,
        });
    }

    async fn persist(&self, update: StepUpdate) {
        while self.write_status(update.clone()).await.is_err() {
            sleep(self.interval).await;
        }
    }

    async fn write_status(&self, update: StepUpdate) -> Result<bool, BoxedError> {
        let writer = Arc::clone(&self.writer);
        spawn_blocking(move || writer.set_step_status(&update)).await?
    }

    async fn publish(&self, project_id: i64) {
        let Ok(processing) = self.processing(project_id).await else {
            return;
        };
        let _ = self.events.send(StatusEvent {
            project_id,
            processing,
        });
    }

    async fn read_states(&self, project_id: i64) -> Result<Vec<StepState>, BoxedError> {
        let reader = Arc::clone(&self.reader);
        spawn_blocking(move || reader.step_states(project_id)).await?
    }

    async fn read_generation(
        &self,
        project_id: i64,
        step: ProcessingStep,
    ) -> Result<Option<u32>, BoxedError> {
        let reader = Arc::clone(&self.reader);
        let checkpoint = spawn_blocking(move || reader.step_checkpoint(project_id, step)).await??;
        Ok(checkpoint.map(|found| found.generation))
    }
}

#[cfg(test)]
mod tests {
    use super::{StepWaiting, StopsInARow};

    fn gives_up(endings: &[(StepWaiting, bool)]) -> bool {
        endings
            .iter()
            .fold(StopsInARow::default(), |stops, (reason, saved)| {
                stops.count(*reason, *saved)
            })
            .exhausted()
    }

    #[test]
    fn counts_lost_devices_until_a_unit_is_saved_after_the_last_one() {
        let left = (StepWaiting::Absent, false);
        let left_after_a_unit = (StepWaiting::Absent, true);
        let rests = (StepWaiting::DeviceRests, false);
        let page = (StepWaiting::Lost, false);
        let device = (StepWaiting::DeviceLost, false);
        let device_after_a_unit = (StepWaiting::DeviceLost, true);

        assert!(!gives_up(&[left; 20]));
        assert!(!gives_up(&[device, rests, rests, left, page]));
        assert!(gives_up(&[device, rests, left, page, device]));
        assert!(!gives_up(&[device, left_after_a_unit, device]));
        assert!(!gives_up(&[device_after_a_unit; 20]));
        assert!(gives_up(&[device_after_a_unit, rests, device]));
    }
}
