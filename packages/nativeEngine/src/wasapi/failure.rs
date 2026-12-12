use std::error::Error;

use wasapi::WasapiError;
use windows::{
    Win32::{
        Foundation::E_ACCESSDENIED,
        Media::Audio::{
            AUDCLNT_E_BUFFER_ERROR, AUDCLNT_E_BUFFER_SIZE_ERROR, AUDCLNT_E_CPUUSAGE_EXCEEDED,
            AUDCLNT_E_DEVICE_IN_USE, AUDCLNT_E_DEVICE_INVALIDATED,
            AUDCLNT_E_ENDPOINT_CREATE_FAILED, AUDCLNT_E_ENGINE_FORMAT_LOCKED,
            AUDCLNT_E_ENGINE_PERIODICITY_LOCKED, AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED,
            AUDCLNT_E_INVALID_DEVICE_PERIOD, AUDCLNT_E_NOT_INITIALIZED,
            AUDCLNT_E_RAW_MODE_UNSUPPORTED, AUDCLNT_E_RESOURCES_INVALIDATED,
            AUDCLNT_E_SERVICE_NOT_RUNNING, AUDCLNT_E_UNSUPPORTED_FORMAT,
            AUDCLNT_E_WRONG_ENDPOINT_TYPE,
        },
    },
    core::HRESULT,
};

use crate::input::MICROPHONE_ACCESS_DENIED;

const NAMED: [(HRESULT, &str, &str); 16] = [
    (
        AUDCLNT_E_DEVICE_INVALIDATED,
        "AUDCLNT_E_DEVICE_INVALIDATED",
        "the device was unplugged, disabled or reconfigured",
    ),
    (
        AUDCLNT_E_DEVICE_IN_USE,
        "AUDCLNT_E_DEVICE_IN_USE",
        "another app holds the device in exclusive mode",
    ),
    (
        AUDCLNT_E_SERVICE_NOT_RUNNING,
        "AUDCLNT_E_SERVICE_NOT_RUNNING",
        "the Windows Audio service does not run",
    ),
    (
        AUDCLNT_E_ENDPOINT_CREATE_FAILED,
        "AUDCLNT_E_ENDPOINT_CREATE_FAILED",
        "Windows could not open the device, which may have been unplugged or disabled",
    ),
    (
        AUDCLNT_E_RESOURCES_INVALIDATED,
        "AUDCLNT_E_RESOURCES_INVALIDATED",
        "Windows took back the stream's buffers",
    ),
    (
        AUDCLNT_E_UNSUPPORTED_FORMAT,
        "AUDCLNT_E_UNSUPPORTED_FORMAT",
        "the device does not take the stream's format",
    ),
    (
        AUDCLNT_E_RAW_MODE_UNSUPPORTED,
        "AUDCLNT_E_RAW_MODE_UNSUPPORTED",
        "the device has no raw mode",
    ),
    (
        AUDCLNT_E_ENGINE_PERIODICITY_LOCKED,
        "AUDCLNT_E_ENGINE_PERIODICITY_LOCKED",
        "another app holds the device at another period",
    ),
    (
        AUDCLNT_E_ENGINE_FORMAT_LOCKED,
        "AUDCLNT_E_ENGINE_FORMAT_LOCKED",
        "another app holds the device in another format",
    ),
    (
        AUDCLNT_E_INVALID_DEVICE_PERIOD,
        "AUDCLNT_E_INVALID_DEVICE_PERIOD",
        "the device does not take the period asked",
    ),
    (
        AUDCLNT_E_BUFFER_SIZE_ERROR,
        "AUDCLNT_E_BUFFER_SIZE_ERROR",
        "the device does not take the buffer's length asked",
    ),
    (
        AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED,
        "AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED",
        "the device does not allow exclusive mode",
    ),
    (
        AUDCLNT_E_CPUUSAGE_EXCEEDED,
        "AUDCLNT_E_CPUUSAGE_EXCEEDED",
        "the stream took more of the processor than the audio engine allows",
    ),
    (
        AUDCLNT_E_BUFFER_ERROR,
        "AUDCLNT_E_BUFFER_ERROR",
        "the device gave no buffer to fill",
    ),
    (
        AUDCLNT_E_WRONG_ENDPOINT_TYPE,
        "AUDCLNT_E_WRONG_ENDPOINT_TYPE",
        "the device plays where it should record, or records where it should play",
    ),
    (
        AUDCLNT_E_NOT_INITIALIZED,
        "AUDCLNT_E_NOT_INITIALIZED",
        "the stream was not opened",
    ),
];

pub(super) fn describe_code(code: HRESULT) -> String {
    NAMED.iter().find(|(named, ..)| *named == code).map_or_else(
        || {
            let message = code.message();
            if message.is_empty() {
                code.to_string()
            } else {
                format!("{message} ({code})")
            }
        },
        |(_, name, words)| format!("{name}, {words} ({code})"),
    )
}

pub(super) fn describe_error(error: &WasapiError) -> String {
    match error {
        WasapiError::Windows(found) => describe_code(found.code()),
        _ => error.to_string(),
    }
}

pub(super) fn describe_refusal(error: &WasapiError) -> String {
    match error {
        WasapiError::Windows(found) if found.code() == E_ACCESSDENIED => {
            log::warn!(
                "Windows refused the microphone: {}",
                describe_code(found.code())
            );
            MICROPHONE_ACCESS_DENIED.to_owned()
        }
        _ => describe_error(error),
    }
}

pub(super) fn describe_any(error: &(dyn Error + Send + Sync + 'static)) -> String {
    error
        .downcast_ref::<WasapiError>()
        .map_or_else(|| error.to_string(), describe_error)
}

#[cfg(test)]
mod tests {
    use musetric_dsp::BoxedError;
    use wasapi::WasapiError;
    use windows::{
        Win32::{
            Foundation::{E_ACCESSDENIED, E_FAIL},
            Media::Audio::{AUDCLNT_E_DEVICE_INVALIDATED, AUDCLNT_E_RAW_MODE_UNSUPPORTED},
        },
        core::{Error, HRESULT},
    };

    use super::{NAMED, describe_any, describe_code, describe_error, describe_refusal};
    use crate::input::MICROPHONE_ACCESS_DENIED;

    fn refused(code: HRESULT) -> WasapiError {
        WasapiError::Windows(Error::from_hresult(code))
    }

    #[test]
    fn names_a_failure_of_the_audio_client() {
        assert_eq!(
            describe_code(AUDCLNT_E_DEVICE_INVALIDATED),
            "AUDCLNT_E_DEVICE_INVALIDATED, the device was unplugged, disabled or reconfigured (0x88890004)",
        );
    }

    #[test]
    fn keeps_the_words_windows_gives() {
        let described = describe_code(E_ACCESSDENIED);
        assert!(described.ends_with(" (0x80070005)"), "{described}");
        assert!(described.len() > " (0x80070005)".len(), "{described}");
    }

    #[test]
    fn gives_the_code_of_a_failure_without_words() {
        let unknown = HRESULT(0x8889_00FF_u32.cast_signed());
        assert_eq!(describe_code(unknown), "0x888900FF");
    }

    #[test]
    fn names_every_code_once() {
        for (index, (code, name, words)) in NAMED.iter().enumerate() {
            assert!(name.starts_with("AUDCLNT_E_"), "{name}");
            assert!(!words.is_empty(), "{name}");
            assert!(
                NAMED[index + 1..].iter().all(|(other, ..)| other != code),
                "{name} twice"
            );
        }
    }

    #[test]
    fn names_a_microphone_that_windows_keeps_from_the_app() {
        assert_eq!(
            describe_refusal(&refused(E_ACCESSDENIED)),
            MICROPHONE_ACCESS_DENIED
        );
        let unplugged = AUDCLNT_E_DEVICE_INVALIDATED;
        assert_eq!(
            describe_refusal(&refused(unplugged)),
            describe_code(unplugged)
        );
        assert_eq!(describe_refusal(&refused(E_FAIL)), describe_code(E_FAIL));
    }

    #[test]
    fn names_a_failure_that_came_as_an_error() {
        let raw = AUDCLNT_E_RAW_MODE_UNSUPPORTED;
        assert_eq!(
            describe_error(&refused(raw)),
            "AUDCLNT_E_RAW_MODE_UNSUPPORTED, the device has no raw mode (0x88890027)",
        );
        let boxed: BoxedError = Box::new(refused(raw));
        assert_eq!(describe_any(boxed.as_ref()), describe_code(raw));
        assert_eq!(describe_error(&refused(E_FAIL)), describe_code(E_FAIL));
        let other: BoxedError = "no device".into();
        assert_eq!(describe_any(other.as_ref()), "no device");
    }
}
