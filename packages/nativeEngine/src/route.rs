use std::sync::{Arc, Mutex, Weak, mpsc::Sender};

use crate::{
    Refused,
    calibration::ListenOrder,
    messenger::Page,
    pages::Data,
    take::{Cut, TakeOrder},
};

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

#[derive(Clone)]
pub(crate) struct Route {
    pub(crate) page: Arc<dyn Page>,
    pub(crate) data: Weak<Mutex<Data>>,
    pub(crate) takes: Sender<TakeOrder>,
    pub(crate) listening: Sender<ListenOrder>,
}

impl Route {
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
