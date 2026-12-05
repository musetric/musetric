use std::fmt;

const SAME_RATE: f64 = 0.5;
const SAME_LATENCY: f64 = 0.001;

#[derive(Clone, Debug)]
pub(super) struct Port {
    pub(super) kind: String,
    pub(super) id: String,
    pub(super) rate: f64,
    pub(super) latency: f64,
    pub(super) channels: isize,
}

impl Port {
    pub(super) fn stays(&self, now: Option<&Self>) -> bool {
        now.is_some_and(|port| {
            port.id == self.id
                && port.channels == self.channels
                && (port.rate - self.rate).abs() < SAME_RATE
                && (port.latency - self.latency).abs() < SAME_LATENCY
        })
    }
}

impl fmt::Display for Port {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{} at {} Hz with {} channels, heard {} s after the stamp",
            self.kind, self.rate, self.channels, self.latency
        )
    }
}

#[cfg(test)]
mod tests {
    use super::Port;

    fn speaker() -> Port {
        Port {
            kind: "Speaker".to_owned(),
            id: "Speaker".to_owned(),
            rate: 48_000.0,
            latency: 0.015_354,
            channels: 2,
        }
    }

    #[test]
    fn stays_after_a_notice_that_changes_nothing_of_it() {
        assert!(speaker().stays(Some(&speaker())), "another category");
        let jitter = Port {
            latency: 0.015_4,
            ..speaker()
        };
        assert!(speaker().stays(Some(&jitter)));
    }

    #[test]
    fn is_lost_with_anything_that_the_stream_took_from_it() {
        let changes = [
            Port {
                id: "00:00".to_owned(),
                ..speaker()
            },
            Port {
                rate: 44_100.0,
                ..speaker()
            },
            Port {
                latency: 0.183,
                ..speaker()
            },
            Port {
                channels: 1,
                ..speaker()
            },
        ];
        for changed in changes {
            assert!(!speaker().stays(Some(&changed)), "{changed}");
            assert!(!changed.stays(Some(&speaker())), "back from {changed}");
        }
        assert!(!speaker().stays(None), "no output at all");
    }
}
