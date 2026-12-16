#![expect(
    unsafe_code,
    reason = "an endpoint's form factor is read through the COM property store"
)]

use musetric_dsp::BoxedError;
use wasapi::Device;
use windows::{
    Media::{
        AudioProcessing,
        Effects::{AudioEffectType, AudioEffectsManager},
        Render::AudioRenderCategory,
    },
    Win32::{
        Media::Audio::{PKEY_AudioEndpoint_FormFactor, Speakers},
        System::Com::{
            STGM_READ,
            StructuredStorage::{PropVariantClear, PropVariantToUInt32},
        },
    },
    core::HSTRING,
};

const RENDER_INTERFACE: &str = "{e6327cad-dcec-4949-ae8a-991e976a79d2}";

const EFFECTS: [&str; 20] = [
    "an effect of the maker",
    "echo cancellation",
    "noise suppression",
    "automatic gain control",
    "beam forming",
    "constant tone removal",
    "an equalizer",
    "loudness equalization",
    "bass boost",
    "virtual surround",
    "virtual headphones",
    "speaker fill",
    "room correction",
    "bass management",
    "environmental effects",
    "speaker protection",
    "speaker compensation",
    "dynamic range compression",
    "far field beam forming",
    "deep noise suppression",
];

fn is_speaker(device: &Device) -> Result<bool, BoxedError> {
    let store = unsafe { device.as_immdevice().OpenPropertyStore(STGM_READ) }?;
    let mut value = unsafe { store.GetValue(&PKEY_AudioEndpoint_FormFactor) }?;
    let form = unsafe { PropVariantToUInt32(&raw const value) };
    unsafe { PropVariantClear(&raw mut value) }?;
    Ok(form? == Speakers.0.cast_unsigned())
}

fn effects_of(id: &HSTRING, mode: AudioProcessing) -> Result<Vec<AudioEffectType>, BoxedError> {
    let manager = AudioEffectsManager::CreateAudioRenderEffectsManagerWithMode(
        id,
        AudioRenderCategory::Other,
        mode,
    )?;
    let effects = manager.GetAudioRenderEffects()?;
    Ok(effects
        .into_iter()
        .map(|effect| effect.AudioEffectType())
        .collect::<Result<_, _>>()?)
}

pub(super) fn name_of(effect: AudioEffectType) -> &'static str {
    usize::try_from(effect.0)
        .ok()
        .and_then(|index| EFFECTS.get(index))
        .copied()
        .unwrap_or(EFFECTS[0])
}

pub(super) fn speaker_processing(device: &Device) -> Result<Vec<AudioEffectType>, BoxedError> {
    if !is_speaker(device)? {
        return Ok(Vec::new());
    }
    let id = HSTRING::from(format!(
        r"\\?\SWD#MMDEVAPI#{}#{RENDER_INTERFACE}",
        device.get_id()?
    ));
    let mut raw = effects_of(&id, AudioProcessing::Raw)?;
    let normal = effects_of(&id, AudioProcessing::Default)?;
    Ok(normal
        .into_iter()
        .filter(|effect| {
            raw.iter()
                .position(|kept| kept == effect)
                .map(|at| raw.swap_remove(at))
                .is_none()
        })
        .collect())
}
