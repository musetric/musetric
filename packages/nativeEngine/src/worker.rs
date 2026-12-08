use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use crate::pages::Data;

const RETURN_WAIT: Duration = Duration::from_millis(500);
const RETURN_POLL: Duration = Duration::from_millis(5);
const POISONED: &str = "the native engine's state is poisoned";

pub(crate) type Report<T> = Sender<Result<T, String>>;

struct Running<N> {
    number: N,
    closing: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

impl<N> Running<N> {
    fn close(self) {
        self.closing.store(true, Ordering::Release);
        self.thread.thread().unpark();
        self.thread.join().ok();
    }
}

#[derive(Default)]
pub(crate) struct Worker<N = ()>(Mutex<Option<Running<N>>>);

impl<N: Copy + PartialEq> Worker<N> {
    pub(crate) fn start<T, R>(&self, number: N, name: &str, run: R) -> Result<T, String>
    where
        T: Send + 'static,
        R: FnOnce(Arc<AtomicBool>, Report<T>) + Send + 'static,
    {
        let (report, opened) = mpsc::channel();
        let mut running = self.0.lock().map_err(|_| POISONED)?;
        if let Some(before) = running.take() {
            before.close();
        }
        let closing = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&closing);
        let thread = thread::Builder::new()
            .name(name.to_owned())
            .spawn(move || run(flag, report))
            .map_err(|error| error.to_string())?;
        *running = Some(Running {
            number,
            closing,
            thread,
        });
        drop(running);
        opened.recv().map_err(|error| error.to_string())?
    }

    pub(crate) fn stop(&self) -> Result<(), String> {
        let mut running = self.0.lock().map_err(|_| POISONED)?;
        if let Some(open) = running.take() {
            open.close();
        }
        Ok(())
    }

    pub(crate) fn stop_numbered(&self, number: N) -> Result<(), String> {
        let mut running = self.0.lock().map_err(|_| POISONED)?;
        if let Some(open) = running.take_if(|open| open.number == number) {
            open.close();
        }
        Ok(())
    }

    pub(crate) fn is_running(&self) -> bool {
        self.0.try_lock().map_or(true, |running| {
            running
                .as_ref()
                .is_some_and(|open| !open.thread.is_finished())
        })
    }
}

pub(crate) fn take_back(
    data: &Mutex<Data>,
    is_freed: impl Fn() -> bool,
    ask: impl Fn(&mut Data) -> bool,
) {
    let began = Instant::now();
    let mut asked = false;
    while !is_freed() && began.elapsed() < RETURN_WAIT {
        if let Ok(mut held) = data.lock() {
            if asked {
                held.control.collect();
            } else {
                asked = ask(&mut held);
            }
        }
        thread::sleep(RETURN_POLL);
    }
}
