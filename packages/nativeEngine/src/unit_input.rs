use std::{num::NonZeroI32, sync::Arc, time::Instant};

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
    is_past: bool,
}

struct Awaited {
    device_id: Option<String>,
    usb_headphones: bool,
}

struct Opened {
    kind: OutputKind,
    failure: Failure,
    wanted: Wanted,
    at: Instant,
    refused_at: Option<Instant>,
}

pub struct UnitInput<H> {
    listeners: [Option<Listener<H>>; LISTENERS],
    awaited: Option<Awaited>,
    opened: Option<Opened>,
    refused_at: Option<Instant>,
    hears: NonZeroI32,
    unheard: NonZeroI32,
}

impl<H> UnitInput<H> {
    #[must_use]
    pub const fn new(hears: NonZeroI32, unheard: NonZeroI32) -> Self {
        Self {
            listeners: [None, None],
            awaited: None,
            opened: None,
            refused_at: None,
            hears,
            unheard,
        }
    }

    pub fn heard(&self) -> impl Iterator<Item = &Arc<H>> {
        self.listeners.iter().flatten().map(|found| &found.heard)
    }

    pub fn await_voice(&mut self, device_id: Option<&str>, usb_headphones: bool) {
        self.awaited = Some(Awaited {
            device_id: device_id.map(ToOwned::to_owned),
            usb_headphones,
        });
    }

    pub fn forget_voice(&mut self) {
        self.awaited = None;
        if let Some(opened) = &mut self.opened {
            opened.refused_at = None;
        }
    }

    #[must_use]
    pub fn refused_at(&self) -> Option<Instant> {
        self.opened.as_ref()?.refused_at
    }

    #[must_use]
    pub fn voice_device(&self) -> Option<&str> {
        self.awaited.as_ref()?.device_id.as_deref()
    }

    fn plays_voice_on(&self, kind: OutputKind) -> bool {
        self.awaited
            .as_ref()
            .is_some_and(|voice| kind.is_headphones(voice.usb_headphones))
    }

    #[must_use]
    pub fn wanted_on(&self, kind: OutputKind) -> Wanted {
        let mut listeners = self.listeners.iter().flatten();
        if listeners.any(|found| matches!(found.ear, Ear::Take) && !found.is_past) {
            return Wanted::Take;
        }
        if self.plays_voice_on(kind) {
            Wanted::Voice
        } else {
            Wanted::Nothing
        }
    }

    pub fn open(&mut self, kind: OutputKind, failure: Failure) -> Wanted {
        let refused_at = self.refused_at.take();
        let wanted = match self.wanted_on(kind) {
            Wanted::Voice if refused_at.is_some() => Wanted::Nothing,
            found => found,
        };
        if wanted == Wanted::Nothing && self.plays_voice_on(kind) {
            self.tell_voice_unheard();
        }
        self.opened = Some(Opened {
            kind,
            failure,
            wanted,
            at: Instant::now(),
            refused_at,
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

    pub fn fail_opening(&mut self, unit_is_new: bool) {
        let opened = self.opened.take();
        let refused = opened.filter(|found| unit_is_new && found.wanted == Wanted::Voice);
        self.refused_at = refused.map(|found| found.at);
    }

    pub fn close(&mut self) {
        self.opened = None;
    }

    pub fn join(&mut self, heard: Arc<H>, ear: Ear) -> Result<(), &'static str> {
        let plays_voice = self
            .opened
            .as_ref()
            .is_some_and(|opened| self.plays_voice_on(opened.kind));
        let place = self
            .listeners
            .iter_mut()
            .find(|place| place.is_none())
            .ok_or(NO_ROOM)?;
        if let Some(opened) = &self.opened {
            let asks = match ear {
                Ear::Take => true,
                Ear::Voice(_) if opened.refused_at.is_some() => return Err(NOT_STARTED),
                Ear::Voice(_) => plays_voice,
            };
            if asks && opened.wanted == Wanted::Nothing {
                opened.failure.report(self.hears);
            }
        }
        *place = Some(Listener {
            heard,
            ear,
            is_past: false,
        });
        Ok(())
    }

    pub fn end_take(&mut self) {
        for found in self.listeners.iter_mut().flatten() {
            found.is_past = matches!(found.ear, Ear::Take);
        }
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

#[cfg(test)]
mod tests {
    use std::{num::NonZeroI32, sync::Arc};

    use super::{Ear, UnitInput, Wanted};
    use crate::{monitoring::OutputKind, output::Failure};

    const HEARS: NonZeroI32 = NonZeroI32::new(1).unwrap();
    const UNHEARD: NonZeroI32 = NonZeroI32::new(2).unwrap();

    fn next_after_a_failed(unit_is_new: bool) -> [Wanted; 3] {
        let mut input = UnitInput::<()>::new(HEARS, UNHEARD);
        input.await_voice(None, false);
        [true, false, false].map(|fails| {
            let wanted = input.open(OutputKind::Wired, Failure::of_this_thread());
            if fails {
                input.fail_opening(unit_is_new);
            } else {
                input.close();
            }
            wanted
        })
    }

    #[test]
    fn opens_once_without_the_voice_after_a_new_unit_refused_its_input() {
        let asked = next_after_a_failed(true);
        assert_eq!(asked, [Wanted::Voice, Wanted::Nothing, Wanted::Voice]);
    }

    #[test]
    fn asks_a_new_unit_for_the_voice_after_a_rested_one_refused_its_input() {
        assert_eq!(next_after_a_failed(false), [Wanted::Voice; 3]);
    }

    #[test]
    fn opens_without_the_microphone_of_a_past_take_and_asks_for_the_next() {
        let mut input = UnitInput::new(HEARS, UNHEARD);
        let past = Arc::new(());
        input.join(Arc::clone(&past), Ear::Take).expect("room");
        input.end_take();
        let failure = Failure::of_this_thread();
        let wanted = input.open(OutputKind::Speaker, failure.clone());
        assert_eq!((wanted, failure.code()), (Wanted::Nothing, None));
        input.leave(&past);
        input.join(Arc::new(()), Ear::Take).expect("room");
        assert_eq!(failure.code(), Some(HEARS));
        assert_eq!(input.wanted_on(OutputKind::Speaker), Wanted::Take);
    }
}
