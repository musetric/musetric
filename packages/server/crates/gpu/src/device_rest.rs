use std::{mem::take, time::Duration};

use tokio::time::Instant;

const WEBKIT_ENDS_EVERY_PAGE_ON_THE_THIRD_CRASH_WITHIN: Duration = Duration::from_secs(30);
const CHROMIUM_BLOCKS_THE_SITE_ON_THE_SECOND_LOSS_WITHIN: Duration = Duration::from_mins(2);
const CHROMIUM_ENDS_WEBGPU_ON_THE_THIRD_CRASH_AND_FORGIVES_ONE_AFTER: Duration =
    Duration::from_mins(5);
const SPARE: Duration = Duration::from_secs(5);

#[derive(Clone, Copy)]
pub(crate) enum Engine {
    WebKit,
    Chromium,
}

impl Engine {
    pub(crate) fn read(user_agent: &str) -> Self {
        if user_agent.contains("AppleWebKit/") && !user_agent.contains("Chrome/") {
            Self::WebKit
        } else {
            Self::Chromium
        }
    }

    fn rest_after_a_loss(self, since_the_last_one: Option<Duration>) -> Duration {
        let one_forgiven = CHROMIUM_ENDS_WEBGPU_ON_THE_THIRD_CRASH_AND_FORGIVES_ONE_AFTER;
        match self {
            Self::WebKit => WEBKIT_ENDS_EVERY_PAGE_ON_THE_THIRD_CRASH_WITHIN / 2 + SPARE,
            Self::Chromium if since_the_last_one.is_some_and(|past| past < 2 * one_forgiven) => {
                one_forgiven + SPARE
            }
            Self::Chromium => CHROMIUM_BLOCKS_THE_SITE_ON_THE_SECOND_LOSS_WITHIN + SPARE,
        }
    }
}

#[derive(Default)]
pub(crate) struct DeviceRest {
    lost_at: Option<Instant>,
    until: Option<Instant>,
    start_asked: bool,
}

impl DeviceRest {
    pub(crate) fn begin(&mut self, engine: Engine) {
        let now = Instant::now();
        let rest = engine.rest_after_a_loss(self.lost_at.map(|before| now - before));
        *self = Self {
            lost_at: Some(now),
            until: Some(now + rest),
            start_asked: false,
        };
    }

    pub(crate) fn left(&self) -> Option<Duration> {
        self.until?
            .checked_duration_since(Instant::now())
            .filter(|left| !left.is_zero())
    }

    pub(crate) fn ask_to_start(&mut self) -> bool {
        self.start_asked = self.left().is_some();
        self.start_asked
    }

    pub(crate) fn hold_back(&mut self, adapter: bool) -> Option<Duration> {
        if take(&mut self.start_asked) && adapter {
            self.until = None;
        }
        self.left()
    }
}
