use std::{
    sync::{Arc, Mutex, Weak, mpsc::Sender},
    time::{Duration, Instant},
};

use crate::{
    Refused,
    calibration::ListenOrder,
    messenger::Page,
    output::Sounding,
    pages::Data,
    take::{Cut, TakeOrder},
};

const ONE_PULL: Duration = Duration::from_millis(1_500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum DeviceChange {
    Gone,
    TakenOver,
    Unknown,
}

impl DeviceChange {
    const fn became(self) -> Option<Became> {
        match self {
            Self::Gone => Some(Became::Gone),
            Self::TakenOver => Some(Became::TakenOver),
            Self::Unknown => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Became {
    Gone,
    TakenOver,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouteDevice {
    Output,
    Microphone,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RouteChange {
    pub device: RouteDevice,
    pub became: Became,
}

struct StreamLoss {
    at: Instant,
    became: Became,
    plays_on: bool,
}

#[derive(Default)]
pub(crate) struct Pull {
    system_told: Option<Instant>,
    stream_lost: Option<StreamLoss>,
}

#[derive(Clone)]
pub(crate) struct Route {
    pub(crate) page: Arc<dyn Page>,
    pub(crate) data: Weak<Mutex<Data>>,
    pub(crate) takes: Sender<TakeOrder>,
    pub(crate) listening: Sender<ListenOrder>,
    pub(crate) sounding: Sounding,
    pub(crate) pull: Arc<Mutex<Pull>>,
}

impl Route {
    pub(crate) fn weigh_stream_loss(&self, change: DeviceChange) -> DeviceChange {
        let Ok(mut pull) = self.pull.lock() else {
            return change;
        };
        let told = pull.system_told.take();
        if change == DeviceChange::Gone && told.is_some_and(|at| at.elapsed() < ONE_PULL) {
            DeviceChange::TakenOver
        } else {
            change
        }
    }

    pub(crate) fn note_stream_loss(&self, change: DeviceChange) {
        let plays_on = self.sounding.plays();
        if let Some(became) = change.became()
            && let Ok(mut pull) = self.pull.lock()
        {
            pull.stream_lost = Some(StreamLoss {
                at: Instant::now(),
                became,
                plays_on,
            });
        }
    }

    pub(crate) fn meet_system_loss(&self) -> bool {
        let Ok(mut pull) = self.pull.lock() else {
            return true;
        };
        let earlier = pull.stream_lost.take();
        let Some(loss) = earlier.filter(|loss| loss.at.elapsed() < ONE_PULL) else {
            pull.system_told = Some(Instant::now());
            return true;
        };
        loss.became == Became::TakenOver && loss.plays_on
    }

    pub(crate) fn tell(&self, device: RouteDevice, change: DeviceChange) -> bool {
        let Some(became) = change.became() else {
            return false;
        };
        self.page.route_changed(RouteChange { device, became });
        self.stop_listening();
        true
    }

    pub(crate) fn stop_listening(&self) {
        let held = self.data.upgrade();
        if let Some(mut data) = held.as_ref().and_then(|data| data.lock().ok()) {
            data.control.set_listening(None).ok();
        }
        self.listening.send(ListenOrder::Cut).ok();
    }

    pub(crate) fn cut_take(&self, reason: Cut, ended: Option<Sender<()>>) -> Result<(), Refused> {
        self.takes
            .send(TakeOrder::Cut(reason, ended))
            .map_err(|_| Refused::Closed)
    }
}
