use std::{mem, num::NonZeroI32, sync::Arc};

use crate::{monitoring::OutputKind, output::Failure};

const LISTENERS: usize = 2;
const NO_ROOM: &str = "the input of the output's unit already has a take and a voice";
const NOT_STARTED: &str = "the output does not start with the microphone";

pub enum Ear {
    Take,
    Voice(Failure),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Wanted {
    Nothing,
    Voice,
    Take,
}

struct Listener<H> {
    heard: Arc<H>,
    ear: Ear,
}

struct Opened {
    port: String,
    kind: OutputKind,
    failure: Failure,
    wanted: Wanted,
    refuses_voice: bool,
}

pub struct UnitInput<H> {
    listeners: [Option<Listener<H>>; LISTENERS],
    awaits_voice: bool,
    voice_port: Option<String>,
    opened: Option<Opened>,
    refuses_voice: bool,
    hears: NonZeroI32,
    unheard: NonZeroI32,
}

impl<H> UnitInput<H> {
    #[must_use]
    pub const fn new(hears: NonZeroI32, unheard: NonZeroI32) -> Self {
        Self {
            listeners: [None, None],
            awaits_voice: false,
            voice_port: None,
            opened: None,
            refuses_voice: false,
            hears,
            unheard,
        }
    }

    pub fn heard(&self) -> impl Iterator<Item = &Arc<H>> {
        self.listeners.iter().flatten().map(|found| &found.heard)
    }

    pub fn await_voice(&mut self) {
        self.awaits_voice = true;
    }

    pub fn forget_voice(&mut self) {
        self.awaits_voice = false;
        self.voice_port = None;
    }

    #[must_use]
    pub fn wanted_on(&self, port: &str, kind: OutputKind) -> Wanted {
        let mut ears = self.listeners.iter().flatten().map(|found| &found.ear);
        if ears.any(|ear| matches!(ear, Ear::Take)) {
            return Wanted::Take;
        }
        let sounds = match kind {
            OutputKind::Usb => self.voice_port.as_deref() == Some(port),
            other => other.is_headphones(),
        };
        if self.awaits_voice && sounds {
            Wanted::Voice
        } else {
            Wanted::Nothing
        }
    }

    pub fn open(&mut self, port: &str, kind: OutputKind, failure: Failure) -> Wanted {
        let refuses_voice = mem::take(&mut self.refuses_voice);
        let wanted = match self.wanted_on(port, kind) {
            Wanted::Voice if refuses_voice => Wanted::Nothing,
            found => found,
        };
        if wanted == Wanted::Nothing && kind.is_headphones() {
            self.tell_voice_unheard();
        }
        self.opened = Some(Opened {
            port: port.to_owned(),
            kind,
            failure,
            wanted,
            refuses_voice,
        });
        wanted
    }

    fn tell_voice_unheard(&self) {
        for found in self.listeners.iter().flatten() {
            if let Ear::Voice(failure) = &found.ear {
                failure.report(self.unheard);
            }
        }
    }

    pub fn fail_opening(&mut self) {
        let opened = self.opened.take();
        self.refuses_voice = opened.is_some_and(|found| found.wanted == Wanted::Voice);
    }

    pub fn close(&mut self) {
        self.opened = None;
    }

    pub fn join(&mut self, heard: Arc<H>, ear: Ear) -> Result<(), &'static str> {
        let place = self
            .listeners
            .iter_mut()
            .find(|place| place.is_none())
            .ok_or(NO_ROOM)?;
        if let Some(opened) = &self.opened {
            let asks = match ear {
                Ear::Take => true,
                Ear::Voice(_) if opened.refuses_voice => return Err(NOT_STARTED),
                Ear::Voice(_) if opened.kind.is_headphones() => {
                    self.voice_port = Some(opened.port.clone());
                    true
                }
                Ear::Voice(_) => false,
            };
            if asks && opened.wanted == Wanted::Nothing {
                opened.failure.report(self.hears);
            }
        }
        *place = Some(Listener { heard, ear });
        Ok(())
    }

    pub fn leave(&mut self, heard: &Arc<H>) -> Option<Arc<H>> {
        let place = self.listeners.iter_mut().find(|place| {
            place
                .as_ref()
                .is_some_and(|found| Arc::ptr_eq(&found.heard, heard))
        })?;
        place.take().map(|found| found.heard)
    }
}
