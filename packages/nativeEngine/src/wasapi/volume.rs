#![expect(
    unsafe_code,
    reason = "the wasapi crate neither reads the volume of an endpoint nor tells of its changes"
)]

use std::{
    sync::{
        Arc, Mutex,
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
};

use musetric_dsp::mix::decibels_to_gain;
use wasapi::{DeviceEnumerator, Direction, WasapiError};
use windows::{
    Win32::{
        Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioEndpointVolumeCallback},
        System::Com::CLSCTX_ALL,
    },
    core::Result,
};

use super::{Apartment, describe_error, kind::is_built_in};
use crate::win32::counter_nanos;
use told::Told;

type Levels = Vec<(String, f32)>;
type Hear = dyn Fn(i64, Levels) + Send + Sync;

#[expect(
    clippy::cast_possible_truncation,
    reason = "the gain of an endpoint's volume lies between silence and one"
)]
fn gain_of(volume: &IAudioEndpointVolume) -> Result<f32> {
    if unsafe { volume.GetMute() }?.as_bool() {
        return Ok(0.0);
    }
    let decibels = unsafe { volume.GetMasterVolumeLevel() }?;
    Ok(decibels_to_gain(f64::from(decibels)) as f32)
}

struct Heard {
    levels: Mutex<Levels>,
    hear: Box<Hear>,
}

impl Heard {
    fn turn(&self, nanos: i64, device_id: &str, gain: f32) {
        let Ok(mut levels) = self.levels.lock() else {
            return;
        };
        if let Some(level) = levels.iter_mut().find(|(id, _)| id == device_id) {
            level.1 = gain;
        }
        (self.hear)(nanos, levels.clone());
    }
}

mod told {
    #![expect(
        clippy::inline_always,
        clippy::ref_as_ptr,
        clippy::shadow_reuse,
        reason = "the implement macro of the windows crate writes them"
    )]

    use std::sync::Arc;

    use windows::{
        Win32::Media::Audio::{
            AUDIO_VOLUME_NOTIFICATION_DATA,
            Endpoints::{
                IAudioEndpointVolume, IAudioEndpointVolumeCallback,
                IAudioEndpointVolumeCallback_Impl,
            },
        },
        core::{Result, implement},
    };

    use super::{Heard, gain_of};
    use crate::win32::counter_nanos;

    #[implement(IAudioEndpointVolumeCallback)]
    pub(super) struct Told {
        pub(super) device_id: String,
        pub(super) volume: IAudioEndpointVolume,
        pub(super) heard: Arc<Heard>,
    }

    impl IAudioEndpointVolumeCallback_Impl for Told_Impl {
        fn OnNotify(&self, _: *mut AUDIO_VOLUME_NOTIFICATION_DATA) -> Result<()> {
            let nanos = counter_nanos();
            match gain_of(&self.volume) {
                Ok(gain) => self.heard.turn(nanos, &self.device_id, gain),
                Err(error) => log::warn!("the volume of {} is not read: {error}", self.device_id),
            }
            Ok(())
        }
    }
}

struct Speaker {
    device_id: String,
    volume: IAudioEndpointVolume,
}

fn speakers() -> std::result::Result<Vec<Speaker>, WasapiError> {
    let devices = DeviceEnumerator::new()?;
    let mut found = Vec::new();
    for listed in &devices.get_device_collection(Direction::Render)? {
        let device = listed?;
        if is_built_in(&device) {
            let volume = unsafe { device.as_immdevice().Activate(CLSCTX_ALL, None) }?;
            found.push(Speaker {
                device_id: device.get_id()?,
                volume,
            });
        }
    }
    Ok(found)
}

fn watch(hear: Box<Hear>, stopped: &Receiver<()>) {
    let Some(_apartment) = Apartment::enter() else {
        log::warn!("the system's volume is not followed: COM does not start");
        return;
    };
    let speakers = match speakers() {
        Ok(found) => found,
        Err(error) => {
            log::warn!(
                "the system's volume is not followed: {}",
                describe_error(&error)
            );
            return;
        }
    };
    let levels = speakers
        .iter()
        .filter_map(|speaker| {
            gain_of(&speaker.volume)
                .inspect_err(|error| {
                    log::warn!("the volume of {} is not read: {error}", speaker.device_id);
                })
                .ok()
                .map(|gain| (speaker.device_id.clone(), gain))
        })
        .collect::<Levels>();
    let heard = Arc::new(Heard {
        levels: Mutex::new(levels.clone()),
        hear,
    });
    (heard.hear)(counter_nanos(), levels);
    let followed = speakers
        .into_iter()
        .filter_map(|speaker| {
            let told: IAudioEndpointVolumeCallback = Told {
                device_id: speaker.device_id.clone(),
                volume: speaker.volume.clone(),
                heard: Arc::clone(&heard),
            }
            .into();
            unsafe { speaker.volume.RegisterControlChangeNotify(&told) }
                .inspect_err(|error| {
                    log::warn!(
                        "the volume of {} is not followed: {error}",
                        speaker.device_id
                    );
                })
                .ok()
                .map(|()| (speaker.volume, told))
        })
        .collect::<Vec<_>>();
    stopped.recv().ok();
    for (volume, told) in followed {
        if let Err(error) = unsafe { volume.UnregisterControlChangeNotify(&told) } {
            log::warn!("a follow of the volume does not end: {error}");
        }
    }
}

pub struct SystemVolume {
    stop: Option<Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl SystemVolume {
    pub fn follow(hear: impl Fn(i64, Levels) + Send + Sync + 'static) -> Self {
        let (stop, stopped) = mpsc::channel();
        let boxed: Box<Hear> = Box::new(hear);
        let thread = thread::Builder::new()
            .name("system volume".to_owned())
            .spawn(move || watch(boxed, &stopped))
            .inspect_err(|error| log::warn!("the system's volume is not followed: {error}"))
            .ok();
        Self {
            stop: Some(stop),
            thread,
        }
    }
}

impl Drop for SystemVolume {
    fn drop(&mut self) {
        self.stop.take();
        if let Some(thread) = self.thread.take() {
            thread.join().ok();
        }
    }
}
