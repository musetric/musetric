use std::fmt;

const NO_ERROR: i32 = 0;

pub enum AudioError {
    Status(i32),
    Call { name: &'static str, status: i32 },
    Unexpected(&'static str),
}

pub(super) struct Code(pub(super) i32);

impl fmt::Display for Code {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let letters = self.0.to_be_bytes();
        if letters
            .iter()
            .all(|letter| letter.is_ascii_graphic() || *letter == b' ')
        {
            write!(formatter, "'{}'", String::from_utf8_lossy(&letters))
        } else {
            self.0.fmt(formatter)
        }
    }
}

struct Status(i32);

impl fmt::Display for Status {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "CoreAudio error {}", Code(self.0))
    }
}

impl fmt::Display for AudioError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Status(status) => Status(*status).fmt(formatter),
            Self::Call { name, status } => write!(formatter, "{name}: {}", Status(*status)),
            Self::Unexpected(text) => formatter.write_str(text),
        }
    }
}

pub(super) fn check_call(name: &'static str, status: i32) -> Result<(), AudioError> {
    if status == NO_ERROR {
        Ok(())
    } else {
        Err(AudioError::Call { name, status })
    }
}
