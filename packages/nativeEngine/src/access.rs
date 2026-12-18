#[cfg(target_os = "windows")]
use windows::{
    Security::Authorization::AppCapabilityAccess::{AppCapability, AppCapabilityAccessStatus},
    core::HSTRING,
};

#[cfg(any(target_os = "macos", target_os = "ios"))]
use crate::apple::permission::{Permission, ask_record_permission, record_permission};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MicrophoneAccess {
    Allowed,
    Unasked,
    Blocked,
}

impl MicrophoneAccess {
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Allowed => "allowed",
            Self::Unasked => "unasked",
            Self::Blocked => "blocked",
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn read_microphone_access() -> Result<MicrophoneAccess, String> {
    Ok(match record_permission() {
        Permission::Granted => MicrophoneAccess::Allowed,
        Permission::Denied => MicrophoneAccess::Blocked,
        Permission::Undetermined => MicrophoneAccess::Unasked,
    })
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn ask_microphone_access() -> Result<MicrophoneAccess, String> {
    Ok(if ask_record_permission() {
        MicrophoneAccess::Allowed
    } else {
        MicrophoneAccess::Blocked
    })
}

#[cfg(target_os = "windows")]
fn microphone_capability() -> Result<AppCapability, String> {
    AppCapability::Create(&HSTRING::from("microphone")).map_err(|error| error.to_string())
}

#[cfg(target_os = "windows")]
fn access_of(status: AppCapabilityAccessStatus) -> Result<MicrophoneAccess, String> {
    match status {
        AppCapabilityAccessStatus::Allowed => Ok(MicrophoneAccess::Allowed),
        AppCapabilityAccessStatus::UserPromptRequired => Ok(MicrophoneAccess::Unasked),
        AppCapabilityAccessStatus::DeniedByUser | AppCapabilityAccessStatus::DeniedBySystem => {
            Ok(MicrophoneAccess::Blocked)
        }
        other => Err(format!(
            "the system tells the microphone's access as {}",
            other.0
        )),
    }
}

#[cfg(target_os = "windows")]
pub fn read_microphone_access() -> Result<MicrophoneAccess, String> {
    let status = microphone_capability()?
        .CheckAccess()
        .map_err(|error| error.to_string())?;
    access_of(status)
}

#[cfg(target_os = "windows")]
pub fn ask_microphone_access() -> Result<MicrophoneAccess, String> {
    let status = microphone_capability()?
        .RequestAccessAsync()
        .and_then(|asked| asked.join())
        .map_err(|error| error.to_string())?;
    access_of(status)
}
