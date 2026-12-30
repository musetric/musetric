#![expect(
    unsafe_code,
    reason = "the output's audio thread reads the microphone, and the COM interfaces of WASAPI do not say that they may go to another thread; this module holds the one promise that they may"
)]

use std::{
    num::NonZeroI32,
    sync::{
        Arc,
        atomic::{AtomicI32, Ordering},
    },
};

use wasapi::{
    AudioCaptureClient, AudioClient, Device, DeviceEnumerator, Direction, SampleType, StreamMode,
    WasapiError, WaveFormat,
};

use super::{
    Apartment, code_of, describe, describe_error, describe_refusal, is_gone, kind::is_built_in,
    mode_of, properties, raw_or_usual,
};
use crate::{
    capture::{Captured, Moment, Read, Reader, Run},
    input::{GrantedInput, Input},
    latest::Latest,
    output::{Failure, SAMPLE_RATE},
    periods::period_of,
    route::DeviceChange,
};

const DEFAULT_DEVICE: &str = "default";
const SAMPLE_BITS: usize = 32;
const SAMPLE_BYTES: usize = size_of::<f32>();
const BUFFER_HNS: i64 = 5_000_000;
const NANOS_PER_TICK: i64 = 100;

struct Client {
    client: AudioClient,
    reader: AudioCaptureClient,
}

unsafe impl Send for Client {}
unsafe impl Sync for Client {}

#[derive(Default)]
struct Shared {
    latest: Latest<2>,
    discontinuities: AtomicI32,
}

pub struct WasapiReader {
    client: Arc<Client>,
    shared: Arc<Shared>,
    failure: Failure,
    run: Run,
    packet: Vec<u8>,
    at: usize,
    left: usize,
    frame: i64,
    began: bool,
    failed: bool,
}

impl WasapiReader {
    fn fetch(&mut self) -> bool {
        if self.failed {
            return false;
        }
        match self.client.reader.read_from_device(&mut self.packet) {
            Ok((0, _)) => false,
            Ok((frames, info)) => {
                if info.flags.data_discontinuity && self.began {
                    self.shared.discontinuities.fetch_add(1, Ordering::Relaxed);
                }
                self.began = true;
                self.frame = i64::try_from(info.index).unwrap_or(i64::MAX);
                if !info.flags.timestamp_error {
                    let ticks = i64::try_from(info.timestamp).unwrap_or(i64::MAX);
                    self.shared
                        .latest
                        .store([self.frame, ticks.saturating_mul(NANOS_PER_TICK)]);
                }
                self.at = 0;
                self.left = usize::try_from(frames).unwrap_or(0);
                true
            }
            Err(error) => {
                self.failed = true;
                self.failure.report(code_of(&error));
                false
            }
        }
    }
}

impl Reader for WasapiReader {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        if self.left == 0 && !self.fetch() {
            return Read {
                run: self.run,
                frame: 0,
                count: 0,
            };
        }
        let count = self.left.min(samples.len());
        let (packet, _) = self.packet[self.at * SAMPLE_BYTES..].as_chunks::<SAMPLE_BYTES>();
        for (sample, bytes) in samples.iter_mut().zip(packet).take(count) {
            *sample = f32::from_le_bytes(*bytes);
        }
        let read = Read {
            run: self.run,
            frame: self.frame,
            count,
        };
        self.at += count;
        self.left -= count;
        self.frame += i64::try_from(count).unwrap_or(0);
        read
    }
}

pub struct WasapiInput {
    client: Arc<Client>,
    shared: Arc<Shared>,
    granted: GrantedInput,
    built_in: bool,
    _apartment: Option<Apartment>,
}

impl Drop for WasapiInput {
    fn drop(&mut self) {
        if let Err(error) = self.client.client.stop_stream() {
            log::error!("could not stop the microphone: {}", describe_error(&error));
        }
    }
}

impl WasapiInput {
    const fn run(&self) -> Run {
        Run::first(self.granted.sample_rate)
    }
}

impl Input for WasapiInput {
    type Reader = WasapiReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, WasapiReader), String> {
        let apartment = Apartment::enter();
        let (opened, granted, built_in) =
            open_client(device_id).map_err(|error| describe_refusal(&error))?;
        let client = Arc::new(opened);
        let shared = Arc::new(Shared::default());
        let capacity = usize::try_from(granted.capacity_frames).unwrap_or(0);
        let input = Self {
            client: Arc::clone(&client),
            shared: Arc::clone(&shared),
            granted,
            built_in,
            _apartment: apartment,
        };
        input
            .client
            .client
            .start_stream()
            .map_err(|error| describe_refusal(&error))?;
        let reader = WasapiReader {
            client,
            shared,
            failure,
            run: input.run(),
            packet: vec![0; capacity * SAMPLE_BYTES],
            at: 0,
            left: 0,
            frame: 0,
            began: false,
            failed: false,
        };
        Ok((input, reader))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe("microphone", code)
    }

    fn change(&self, _: NonZeroI32) -> DeviceChange {
        if is_gone(&self.granted.device_id) {
            DeviceChange::Gone
        } else {
            DeviceChange::Unknown
        }
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn is_built_in(&self) -> bool {
        self.built_in
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the stream is far below the f64 mantissa"
    )]
    fn position(&self) -> Option<Captured> {
        let [frame, nanos] = self.shared.latest.load()?;
        Some(Captured {
            run: self.run(),
            moment: Moment {
                frame: frame as f64,
                nanos,
            },
        })
    }

    fn overruns(&self) -> i32 {
        self.shared.discontinuities.load(Ordering::Relaxed)
    }
}

fn device_of(device_id: Option<&str>) -> Result<Device, WasapiError> {
    let enumerator = DeviceEnumerator::new()?;
    match device_id {
        None | Some("" | DEFAULT_DEVICE) => enumerator.get_default_device(Direction::Capture),
        Some(id) => enumerator.get_device(id),
    }
}

fn open_client(device_id: Option<&str>) -> Result<(Client, GrantedInput, bool), WasapiError> {
    let device = device_of(device_id)?;
    let format = WaveFormat::new(
        SAMPLE_BITS,
        SAMPLE_BITS,
        SampleType::Float,
        SAMPLE_RATE as usize,
        1,
        None,
    );
    let (client, raw) = raw_or_usual("microphone", |raw| {
        let mut client = device.get_iaudioclient()?;
        client.set_properties(properties(raw))?;
        client.initialize_client(
            &format,
            Direction::Capture,
            StreamMode::PollingShared {
                autoconvert: true,
                buffer_duration_hns: BUFFER_HNS,
            },
            None,
        )?;
        Ok(client)
    })?;
    let mix = client.get_mixformat()?;
    let (period, _) = client.get_device_period()?;
    let granted = GrantedInput {
        path: format!(
            "WASAPI shared {}, polled, from {} Hz of {} channels",
            mode_of(raw),
            mix.get_samplespersec(),
            mix.get_nchannels()
        ),
        device_id: device.get_id()?,
        sample_rate: SAMPLE_RATE,
        burst_frames: period_of(period).map_or(0, u32::cast_signed),
        capacity_frames: client.get_buffer_size()?.cast_signed(),
    };
    let reader = client.get_audiocaptureclient()?;
    Ok((Client { client, reader }, granted, is_built_in(&device)))
}
