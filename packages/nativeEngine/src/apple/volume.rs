use std::sync::Arc;

use musetric_dsp::mix::decibels_to_gain;
use objc2_core_audio::{
    kAudioDevicePropertyMute, kAudioDevicePropertyVolumeDecibels, kAudioDevicePropertyVolumeScalar,
    kAudioObjectPropertyElementMain,
};

use super::{
    clock::now_nanos,
    coreaudio::{
        Device, PropertyListener, Scope, channels, is_muted, system_devices, transport, uid,
        volume_decibels, volume_elements,
    },
    error::AudioError,
    kind::BUILT_IN,
};

type Levels = Vec<(String, f32)>;
type Told = Box<dyn Fn() + Send + Sync>;

struct Speaker {
    device: Device,
    id: String,
    elements: Vec<u32>,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the gain of a device's volume lies between silence and one"
)]
fn gain_of(speaker: &Speaker) -> Result<f32, AudioError> {
    if is_muted(speaker.device)? {
        return Ok(0.0);
    }
    if speaker.elements.is_empty() {
        return Ok(1.0);
    }
    let mut sum = 0.0;
    for &element in &speaker.elements {
        sum += decibels_to_gain(f64::from(volume_decibels(speaker.device, element)?));
    }
    let count = u32::try_from(speaker.elements.len()).unwrap_or(u32::MAX);
    Ok((sum / f64::from(count)) as f32)
}

fn levels(speakers: &[Speaker]) -> Levels {
    speakers
        .iter()
        .filter_map(|speaker| {
            gain_of(speaker)
                .inspect_err(|error| {
                    log::warn!(
                        "the volume of the device {} cannot be read: {error}",
                        speaker.id
                    );
                })
                .ok()
                .map(|gain| (speaker.id.clone(), gain))
        })
        .collect()
}

fn speaker_of(device: Device) -> Result<Option<Speaker>, AudioError> {
    let outputs = channels(device, Scope::Output)?;
    if outputs == 0 || transport(device)? != BUILT_IN {
        return Ok(None);
    }
    Ok(Some(Speaker {
        device,
        id: uid(device)?,
        elements: volume_elements(device, outputs),
    }))
}

fn speakers() -> Vec<Speaker> {
    system_devices()
        .inspect_err(|error| log::warn!("the devices cannot be listed: {error}"))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|device| {
            speaker_of(device)
                .inspect_err(|error| log::warn!("the device {device} cannot be read: {error}"))
                .ok()
                .flatten()
        })
        .collect()
}

pub struct SystemVolume {
    _listeners: Vec<PropertyListener<Told>>,
}

impl SystemVolume {
    pub fn follow(hear: impl Fn(i64, Levels) + Send + Sync + 'static) -> Self {
        let speakers = Arc::new(speakers());
        let heard = Arc::new(move |found: &[Speaker]| hear(now_nanos(), levels(found)));
        heard(&speakers);
        let listeners = speakers
            .iter()
            .filter_map(|speaker| {
                let mut watched: Vec<_> = speaker
                    .elements
                    .iter()
                    .flat_map(|&element| {
                        [
                            (kAudioDevicePropertyVolumeScalar, element),
                            (kAudioDevicePropertyVolumeDecibels, element),
                        ]
                    })
                    .collect();
                watched.push((kAudioDevicePropertyMute, kAudioObjectPropertyElementMain));
                let (told, listed) = (Arc::clone(&heard), Arc::clone(&speakers));
                PropertyListener::<Told>::listen_in(
                    speaker.device,
                    Scope::Output,
                    &watched,
                    Box::new(move || told(&listed)),
                )
                .inspect_err(|error| {
                    log::warn!(
                        "the volume of the device {} cannot be followed: {error}",
                        speaker.id
                    );
                })
                .ok()
            })
            .collect();
        Self {
            _listeners: listeners,
        }
    }
}
