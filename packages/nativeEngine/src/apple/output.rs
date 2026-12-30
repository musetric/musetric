use std::{
    hint,
    num::NonZeroI32,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use objc2_core_audio_types::{AudioTimeStamp, AudioTimeStampFlags};

#[cfg(target_os = "macos")]
use super::device as route;
#[cfg(target_os = "ios")]
use super::session as route;
use super::{
    clock::{host_time_nanos, now_nanos},
    error::AudioError,
    timeline::{Call, Stamp, Timeline, WIDEST_BUFFER, same_size},
    unit::PlayingUnit,
};
use crate::{
    output::{AudioThread, CHANNELS, Failure, Granted, Output, Position},
    route::DeviceChange,
};
use route::{BUFFERS, MAKES_UP_CYCLES, PATH, REST, Route, describe_loss};

const WARM_UP: Duration = Duration::from_millis(30);
const CALL_WAIT: Duration = Duration::from_millis(50);
const CALL_LEFT: Duration = Duration::from_micros(100);
const RESIZE_WAIT: Duration = Duration::from_millis(100);
const RESIZE_POLL: Duration = Duration::from_millis(1);
const NOT_WIDER: &str = "the system gave no wider one";

type Handler = Box<dyn Fn(&AudioTimeStamp, &mut [f32]) + Send + Sync>;

fn stamp_of(time: &AudioTimeStamp) -> Option<Stamp> {
    time.mFlags
        .contains(AudioTimeStampFlags::SampleHostTimeValid)
        .then(|| Stamp {
            sample_time: time.mSampleTime,
            host_nanos: host_time_nanos(time.mHostTime).cast_signed(),
        })
}

fn frames_of(output: &[f32]) -> u32 {
    u32::try_from(output.len() / CHANNELS as usize).unwrap_or(u32::MAX)
}

fn mix_down(output: &mut [f32]) {
    for frame in output.as_chunks_mut::<2>().0 {
        *frame = [frame[0].midpoint(frame[1]); 2];
    }
}

fn spin(limit: Duration, happened: impl Fn() -> bool) {
    let started = Instant::now();
    while !happened() && started.elapsed() < limit {
        hint::spin_loop();
    }
}

fn wider_buffer(granted: &Granted) -> Option<u32> {
    let frames = granted.buffer_frames.cast_unsigned();
    let wider = (frames + frames / 2).next_power_of_two();
    (wider <= granted.capacity_frames.cast_unsigned()).then_some(wider)
}

pub struct CoreAudio {
    _unit: PlayingUnit<Handler>,
    route: Route,
    timeline: Arc<Timeline>,
    granted: Granted,
    resize_gaps: i32,
    overloads: i32,
}

impl CoreAudio {
    fn start(attempt: u32, audio: AudioThread, failure: Failure) -> Result<Self, AudioError> {
        let (route, unit) = Route::open(attempt, failure)?;
        #[cfg(target_os = "ios")]
        route::follow_turn(&audio)?;
        let buffer_frames = route.buffer_frames()?.cast_signed();
        let is_mono = route.is_mono;
        #[cfg(target_os = "macos")]
        let told_overloads = Some(Arc::clone(&route.overloads));
        #[cfg(target_os = "ios")]
        let told_overloads = None;
        let timeline = Arc::new(Timeline::new(
            route.latency_nanos,
            MAKES_UP_CYCLES,
            told_overloads,
        ));
        let rendered = Arc::clone(&timeline);
        let handler: Handler = Box::new(move |time, output| {
            let entered_nanos = now_nanos();
            audio.render(output);
            if is_mono {
                mix_down(output);
            }
            rendered.record(&Call {
                stamp: stamp_of(time),
                frames: frames_of(output),
                entered_nanos,
                left_nanos: now_nanos(),
            });
        });
        let granted = Granted {
            path: PATH.to_owned(),
            #[cfg(target_os = "ios")]
            device_id: Some(route.device_id.clone()),
            #[cfg(target_os = "macos")]
            device_id: route.device_id.clone(),
            burst_frames: buffer_frames,
            buffer_frames,
            capacity_frames: route.widest_buffer.min(WIDEST_BUFFER).cast_signed(),
            untold_frames: 0,
            processed: false,
        };
        let playing = unit.play(handler);
        if playing.is_err() {
            #[cfg(target_os = "macos")]
            route.report_gone();
            #[cfg(target_os = "ios")]
            route.report_unplayed();
        }
        Ok(Self {
            _unit: playing?,
            route,
            timeline,
            granted,
            resize_gaps: 0,
            overloads: 0,
        })
    }

    fn resize(&mut self, buffer_frames: u32) -> Result<(), AudioError> {
        let timeline = &self.timeline;
        let call_frames = timeline.call_frames();
        spin(WARM_UP, || false);
        let written = timeline.written();
        spin(CALL_WAIT, || timeline.written() != written);
        spin(CALL_LEFT, || false);
        let gaps = timeline.gaps();
        self.route.set_buffer_frames(buffer_frames)?;
        let asked = Instant::now();
        while same_size(timeline.call_frames(), call_frames) && asked.elapsed() < RESIZE_WAIT {
            thread::sleep(RESIZE_POLL);
        }
        self.resize_gaps += timeline.gaps() - gaps;
        let granted = self
            .route
            .buffer_frames()
            .unwrap_or_else(|_| timeline.call_frames());
        let before = self.granted.buffer_frames;
        self.granted.burst_frames = granted.cast_signed();
        self.granted.buffer_frames = granted.cast_signed();
        if self.granted.buffer_frames <= before {
            return Err(AudioError::Unexpected(NOT_WIDER));
        }
        log::info!("the output has a buffer of {granted} frames from now on");
        Ok(())
    }
}

impl Output for CoreAudio {
    type Attempt = u32;

    const ATTEMPTS: &'static [u32] = BUFFERS;

    const REST: Option<Duration> = REST;

    fn clock_nanos() -> i64 {
        now_nanos()
    }

    fn open(
        attempt: u32,
        _device_id: Option<&str>,
        audio: AudioThread,
        failure: Failure,
    ) -> Result<Self, String> {
        Self::start(attempt, audio, failure).map_err(|error| error.to_string())
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_loss(code).to_owned()
    }

    #[cfg(target_os = "ios")]
    fn end_take() {
        route::end_take();
    }

    #[cfg(target_os = "ios")]
    fn reopens(code: NonZeroI32) -> bool {
        route::reopens(code)
    }

    #[cfg(target_os = "macos")]
    fn change(&self, code: NonZeroI32) -> DeviceChange {
        self.route.change(code)
    }

    #[cfg(target_os = "ios")]
    fn change(&self, code: NonZeroI32) -> DeviceChange {
        route::change_unopened(code)
    }

    fn change_unopened(code: NonZeroI32) -> DeviceChange {
        route::change_unopened(code)
    }

    fn granted(&self) -> &Granted {
        &self.granted
    }

    fn is_built_in_speaker(&self) -> bool {
        self.route.built_in
    }

    fn position(&self) -> Option<Position> {
        self.timeline.position()
    }

    fn underruns(&self) -> i32 {
        self.timeline.gaps() - self.resize_gaps
    }

    #[cfg(target_os = "ios")]
    fn rest(self) {
        let Self {
            _unit: unit, route, ..
        } = self;
        route.rest(unit);
    }

    fn widen(&mut self) -> Result<(), String> {
        if self.timeline.overloads() == self.overloads {
            return Ok(());
        }
        let widened = match wider_buffer(&self.granted) {
            Some(wider) => self.resize(wider).map_err(|error| error.to_string()),
            None => Ok(()),
        };
        self.overloads = self.timeline.overloads();
        widened
    }
}
