mod browser;
mod checkpoint_persist;
mod gains;
mod json_units;
pub(crate) mod models;
mod result_check;
mod separation;
mod separation_sink;
mod stage_attempt;
mod stem_files;
mod steps;
mod transcribe;
mod transcribe_units;

use std::{path::PathBuf, sync::Arc, time::Duration};

use musetric_db::{PendingJob, ProcessingStep};

pub(crate) use gains::{Gains, read_gains};
use musetric_jobs::{StepAnswer, StepOutcome, StepPhase, StepReport, StepRunner, StepWaiting};

use musetric_gpu::{Downloads, ExecutorHost};
use tokio::{
    sync::{Mutex, MutexGuard},
    time::timeout,
};

use crate::{
    analysis::{
        browser::{answer, require_executor},
        models::ModelPins,
    },
    storage::Storage,
};

pub(crate) type ExecutorTurn = Arc<Mutex<()>>;

pub(crate) const STEP_IDLE_LIMIT: Duration = Duration::from_mins(10);
const TURN_BEAT: Duration = Duration::from_secs(30);

async fn wait_for_turn<'a>(turn: &'a Mutex<()>, report: &StepReport) -> MutexGuard<'a, ()> {
    let waiting = turn.lock();
    tokio::pin!(waiting);
    loop {
        if let Ok(guard) = timeout(TURN_BEAT, &mut waiting).await {
            return guard;
        }
        report(StepPhase::Preparing { download: None });
    }
}

#[derive(Clone)]
pub(crate) struct AnalysisContext {
    pub(crate) storage: Arc<Storage>,
    pub(crate) downloads: Arc<Downloads>,
    pub(crate) models_path: PathBuf,
    pub(crate) pins: Arc<ModelPins>,
    pub(crate) host: Arc<ExecutorHost>,
    pub(crate) turn: ExecutorTurn,
}

pub(crate) struct AnalysisRunner {
    context: AnalysisContext,
}

impl AnalysisRunner {
    pub(crate) fn create(context: AnalysisContext) -> Self {
        Self { context }
    }
}

impl StepRunner for AnalysisRunner {
    fn hindrance(&self) -> Option<StepWaiting> {
        let StepAnswer::Waiting(reason) = answer(require_executor(&self.context)) else {
            return None;
        };
        Some(reason)
    }

    fn try_now(&self) {
        self.context.downloads.try_now();
    }

    fn rest(&self) {
        if let Ok(_turn) = self.context.turn.try_lock() {
            self.context.host.reload_executor();
        }
    }

    fn run<'a>(&'a self, job: &'a PendingJob, report: &'a StepReport) -> StepOutcome<'a> {
        Box::pin(async move {
            let _turn = wait_for_turn(&self.context.turn, report).await;
            self.step(job, report).await
        })
    }
}

impl AnalysisRunner {
    fn step<'a>(&'a self, job: &'a PendingJob, report: &'a StepReport) -> StepOutcome<'a> {
        match job.step {
            ProcessingStep::Transcription => Box::pin(transcribe::run(&self.context, job, report)),
            _ => {
                match steps::create(job.step, &self.context.models_path, &self.context.pins) {
                    Some(analysis) => Box::pin(async move {
                        browser::run(&self.context, job, report, &analysis).await
                    }),
                    None => Box::pin(separation::run(&self.context, job, report)),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use musetric_jobs::StepPhase;
    use tokio::time::{Instant, sleep};

    use super::{ExecutorTurn, STEP_IDLE_LIMIT, wait_for_turn};

    #[tokio::test(start_paused = true)]
    async fn keeps_a_step_alive_while_it_waits_for_the_executor() {
        let turn = ExecutorTurn::default();
        let held = turn.lock().await;
        let started = Instant::now();
        let beats = Arc::new(Mutex::new(vec![started]));
        let heard = Arc::clone(&beats);
        let report = move |phase: StepPhase| {
            assert!(matches!(phase, StepPhase::Preparing { download: None }));
            heard
                .lock()
                .expect("the beats should lock")
                .push(Instant::now());
        };
        let waiting = wait_for_turn(&turn, &report);
        tokio::pin!(waiting);

        tokio::select! {
            _ = &mut waiting => panic!("the turn is still held"),
            () = sleep(STEP_IDLE_LIMIT * 3) => {}
        }
        drop(held);
        let _turn = waiting.await;

        let heard_at = beats.lock().expect("the beats should lock").clone();
        assert!(heard_at.len() > 3);
        assert!(
            heard_at
                .windows(2)
                .all(|pair| pair[1] - pair[0] < STEP_IDLE_LIMIT / 2)
        );
    }
}
