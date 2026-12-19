#![allow(
    unsafe_code,
    clippy::all,
    clippy::pedantic,
    clippy::nursery,
    clippy::restriction,
    missing_docs
)]

#[cfg(not(target_os = "macos"))]
fn main() {
    println!("this probe runs on macOS only");
}

#[cfg(target_os = "macos")]
fn main() {
    mac::run();
}

#[cfg(target_os = "macos")]
mod mac {
    use std::{
        ffi::{c_int, c_void},
        fs,
        io::Write,
        mem::size_of,
        path::PathBuf,
        ptr::{self, NonNull},
        sync::{Mutex, OnceLock},
        thread,
        time::Duration,
    };

    use musetric_native_engine::apple::coreaudio::{
        Device, InputProc, input_device, input_format, name, system_device, transport, uid,
    };
    use objc2_core_audio::{
        AudioDeviceCreateIOProcID, AudioDeviceDestroyIOProcID, AudioDeviceIOProcID,
        AudioDeviceStart, AudioDeviceStop, AudioObjectAddPropertyListener,
        AudioObjectGetPropertyData, AudioObjectHasProperty, AudioObjectID,
        AudioObjectIsPropertySettable, AudioObjectPropertyAddress,
        AudioObjectRemovePropertyListener, AudioObjectSetPropertyData,
        kAudioDevicePropertyBufferFrameSize, kAudioDevicePropertyDataSource,
        kAudioDevicePropertyLatency, kAudioDevicePropertyMute,
        kAudioDevicePropertyNominalSampleRate, kAudioDevicePropertySafetyOffset,
        kAudioDevicePropertyStreams, kAudioDevicePropertyVolumeDecibels,
        kAudioDevicePropertyVolumeScalar, kAudioDeviceTransportTypeBuiltIn,
        kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyElementMain,
        kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyScopeInput,
        kAudioObjectPropertyScopeOutput, kAudioStreamPropertyLatency,
    };
    use objc2_core_audio_types::{AudioBufferList, AudioTimeStamp};

    const SPEAKER: u32 = u32::from_be_bytes(*b"ispk");
    const MICROPHONE: u32 = u32::from_be_bytes(*b"imic");
    const SPEAKER_UID: &str = "BuiltInSpeakerDevice";
    const TURNS: usize = 16;
    const LOUDEST: f32 = 0.30;
    const LOUD: f32 = 0.30;
    const QUIET: f32 = 0.15;
    const BUFFER: u32 = 256;
    const SIGHUP: c_int = 1;
    const SIGINT: c_int = 2;
    const SIGTERM: c_int = 15;
    const SIG_BLOCK: c_int = 1;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Timebase {
        numer: u32,
        denom: u32,
    }

    unsafe extern "C" {
        safe fn mach_absolute_time() -> u64;
        fn mach_timebase_info(info: *mut Timebase) -> i32;
        fn pthread_sigmask(how: c_int, set: *const u32, old: *mut u32) -> c_int;
        fn sigwait(set: *const u32, signal: *mut c_int) -> c_int;
    }

    static FOUND: Mutex<Option<(Device, Vec<(u32, f32)>)>> = Mutex::new(None);

    fn restore() {
        let held = FOUND.lock().map(|mut found| found.take());
        if let Ok(Some((device, found))) = held {
            for (element, value) in found {
                write(
                    device,
                    address(
                        kAudioDevicePropertyVolumeScalar,
                        kAudioObjectPropertyScopeOutput,
                        element,
                    ),
                    value,
                );
            }
            eprintln!("the volume found is restored");
        }
    }

    fn guard_signals() {
        let set: u32 = (1 << (SIGHUP - 1)) | (1 << (SIGINT - 1)) | (1 << (SIGTERM - 1));
        unsafe { pthread_sigmask(SIG_BLOCK, &raw const set, ptr::null_mut()) };
        thread::spawn(move || {
            let mut signal: c_int = 0;
            unsafe { sigwait(&raw const set, &raw mut signal) };
            restore();
            std::process::exit(128 + signal);
        });
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            restore();
            previous(info);
        }));
    }

    fn nanos_of(host: u64) -> f64 {
        static BASE: OnceLock<Timebase> = OnceLock::new();
        let base = *BASE.get_or_init(|| {
            let mut found = Timebase { numer: 1, denom: 1 };
            unsafe { mach_timebase_info(&raw mut found) };
            found
        });
        host as f64 * f64::from(base.numer) / f64::from(base.denom)
    }

    fn now() -> f64 {
        nanos_of(mach_absolute_time())
    }

    fn address(selector: u32, scope: u32, element: u32) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            mSelector: selector,
            mScope: scope,
            mElement: element,
        }
    }

    fn read<T: Copy + Default>(object: AudioObjectID, at: AudioObjectPropertyAddress) -> Option<T> {
        let mut value = T::default();
        let mut size = size_of::<T>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                object,
                NonNull::from(&at),
                0,
                ptr::null(),
                NonNull::from(&mut size),
                NonNull::from(&mut value).cast(),
            )
        };
        (status == 0).then_some(value)
    }

    fn write<T: Copy>(object: AudioObjectID, at: AudioObjectPropertyAddress, value: T) -> bool {
        let status = unsafe {
            AudioObjectSetPropertyData(
                object,
                NonNull::from(&at),
                0,
                ptr::null(),
                size_of::<T>() as u32,
                NonNull::from(&value).cast(),
            )
        };
        status == 0
    }

    fn has(object: AudioObjectID, at: AudioObjectPropertyAddress) -> bool {
        unsafe { AudioObjectHasProperty(object, NonNull::from(&at)) }
    }

    fn settable(object: AudioObjectID, at: AudioObjectPropertyAddress) -> bool {
        let mut answer: u8 = 0;
        let status = unsafe {
            AudioObjectIsPropertySettable(
                object,
                NonNull::from(&at),
                NonNull::from(&mut answer).cast(),
            )
        };
        status == 0 && answer != 0
    }

    fn fourcc(code: u32) -> String {
        code.to_be_bytes()
            .iter()
            .map(|&b| if b.is_ascii_graphic() { b as char } else { '.' })
            .collect()
    }

    fn latency(device: Device, scope: u32) -> u32 {
        let of_device: u32 =
            read(device, address(kAudioDevicePropertyLatency, scope, 0)).unwrap_or(0);
        let streams_at = address(kAudioDevicePropertyStreams, scope, 0);
        let mut streams = [0u32; 8];
        let mut size = (streams.len() * 4) as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                device,
                NonNull::from(&streams_at),
                0,
                ptr::null(),
                NonNull::from(&mut size),
                NonNull::from(&mut streams).cast(),
            )
        };
        let of_stream: u32 = if status == 0 && size >= 4 {
            read(
                streams[0],
                address(
                    kAudioStreamPropertyLatency,
                    kAudioObjectPropertyScopeGlobal,
                    0,
                ),
            )
            .unwrap_or(0)
        } else {
            0
        };
        of_device + of_stream
    }

    struct Volume {
        device: Device,
        elements: Vec<u32>,
        found: Vec<f32>,
    }

    impl Volume {
        fn find(device: Device) -> Self {
            let main = address(
                kAudioDevicePropertyVolumeScalar,
                kAudioObjectPropertyScopeOutput,
                kAudioObjectPropertyElementMain,
            );
            let elements = if has(device, main) && settable(device, main) {
                vec![kAudioObjectPropertyElementMain]
            } else {
                (1..=8)
                    .filter(|&e| {
                        let at = address(
                            kAudioDevicePropertyVolumeScalar,
                            kAudioObjectPropertyScopeOutput,
                            e,
                        );
                        has(device, at) && settable(device, at)
                    })
                    .collect()
            };
            let found = elements
                .iter()
                .map(|&e| {
                    read::<f32>(
                        device,
                        address(
                            kAudioDevicePropertyVolumeScalar,
                            kAudioObjectPropertyScopeOutput,
                            e,
                        ),
                    )
                    .unwrap_or(f32::NAN)
                })
                .collect();
            Self {
                device,
                elements,
                found,
            }
        }

        fn set(&self, to: f32) {
            assert!(
                to <= LOUDEST,
                "the probe never turns the speakers above 30 %"
            );
            for &e in &self.elements {
                write(
                    self.device,
                    address(
                        kAudioDevicePropertyVolumeScalar,
                        kAudioObjectPropertyScopeOutput,
                        e,
                    ),
                    to,
                );
            }
        }

        fn decibels(&self) -> Vec<f32> {
            self.elements
                .iter()
                .map(|&e| {
                    read::<f32>(
                        self.device,
                        address(
                            kAudioDevicePropertyVolumeDecibels,
                            kAudioObjectPropertyScopeOutput,
                            e,
                        ),
                    )
                    .unwrap_or(f32::NAN)
                })
                .collect()
        }
    }

    impl Drop for Volume {
        fn drop(&mut self) {
            restore();
        }
    }

    static TOLD: Mutex<Vec<f64>> = Mutex::new(Vec::new());
    static WRITTEN: Mutex<Vec<(f64, f64)>> = Mutex::new(Vec::new());
    static SOUNDING: Mutex<Vec<(f64, f64)>> = Mutex::new(Vec::new());
    static HEARD: Mutex<(Vec<f32>, Vec<(usize, f64)>)> = Mutex::new((Vec::new(), Vec::new()));

    struct Tone {
        phase: f64,
        rate: f64,
        latency: f64,
    }

    unsafe extern "C-unwind" fn told(
        _: AudioObjectID,
        _: u32,
        _: NonNull<AudioObjectPropertyAddress>,
        _: *mut c_void,
    ) -> i32 {
        TOLD.lock().unwrap().push(now());
        0
    }

    unsafe extern "C-unwind" fn play(
        _: AudioObjectID,
        _: NonNull<AudioTimeStamp>,
        _: NonNull<AudioBufferList>,
        _: NonNull<AudioTimeStamp>,
        output: NonNull<AudioBufferList>,
        time: NonNull<AudioTimeStamp>,
        data: *mut c_void,
    ) -> i32 {
        let entered = now();
        let tone = unsafe { &mut *data.cast::<Tone>() };
        let list = unsafe { &mut *output.as_ptr() };
        let time = unsafe { time.as_ref() };
        let buffers = unsafe {
            std::slice::from_raw_parts_mut(
                (&raw mut list.mBuffers).cast::<objc2_core_audio_types::AudioBuffer>(),
                list.mNumberBuffers as usize,
            )
        };
        let mut frames = 0usize;
        let start_phase = tone.phase;
        for buffer in buffers.iter_mut() {
            let channels = buffer.mNumberChannels.max(1) as usize;
            let samples = unsafe {
                std::slice::from_raw_parts_mut(
                    buffer.mData.cast::<f32>(),
                    buffer.mDataByteSize as usize / 4,
                )
            };
            let mut phase = start_phase;
            frames = samples.len() / channels;
            for frame in samples.chunks_exact_mut(channels) {
                let s = (0.1 * (phase * std::f64::consts::TAU).sin()) as f32;
                phase = (phase + 1_000.0 / tone.rate).fract();
                frame.fill(s);
            }
            tone.phase = phase;
        }
        let host = nanos_of(time.mHostTime);
        SOUNDING
            .lock()
            .unwrap()
            .push((host + tone.latency, time.mSampleTime));
        WRITTEN
            .lock()
            .unwrap()
            .push((entered, time.mSampleTime + frames as f64));
        0
    }

    fn interp(xs: &[(f64, f64)], x: f64) -> f64 {
        let i = xs.partition_point(|p| p.0 < x).clamp(1, xs.len() - 1);
        let (a, b) = (xs[i - 1], xs[i]);
        a.1 + (b.1 - a.1) * (x - a.0) / (b.0 - a.0)
    }

    fn step_of(written: &[(f64, f64)], x: f64) -> f64 {
        let i = written.partition_point(|p| p.0 <= x);
        if i == 0 { f64::NAN } else { written[i - 1].1 }
    }

    fn wav(path: &PathBuf, samples: &[f32], rate: u32) {
        let mut bytes = Vec::with_capacity(44 + samples.len() * 2);
        let data = (samples.len() * 2) as u32;
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(rate * 2).to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data.to_le_bytes());
        for &s in samples {
            bytes.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32_767.0) as i16).to_le_bytes());
        }
        fs::write(path, bytes).unwrap();
    }

    pub(super) fn run() {
        let out = PathBuf::from(
            std::env::args()
                .nth(1)
                .expect("give the folder the probe writes into"),
        );
        fs::create_dir_all(&out).unwrap();
        guard_signals();
        let speaker: Device = system_device(kAudioHardwarePropertyDefaultOutputDevice)
            .map_err(|e| e.to_string())
            .unwrap();
        let microphone = input_device(None).map_err(|e| e.to_string()).unwrap();
        let out_rate: f64 = read(
            speaker,
            address(
                kAudioDevicePropertyNominalSampleRate,
                kAudioObjectPropertyScopeGlobal,
                0,
            ),
        )
        .unwrap();
        let out_source: Option<u32> = read(
            speaker,
            address(
                kAudioDevicePropertyDataSource,
                kAudioObjectPropertyScopeOutput,
                0,
            ),
        );
        let in_source: Option<u32> = read(
            microphone,
            address(
                kAudioDevicePropertyDataSource,
                kAudioObjectPropertyScopeInput,
                0,
            ),
        );
        let out_latency = latency(speaker, kAudioObjectPropertyScopeOutput);
        let out_safety: u32 = read(
            speaker,
            address(
                kAudioDevicePropertySafetyOffset,
                kAudioObjectPropertyScopeOutput,
                0,
            ),
        )
        .unwrap_or(0);
        let buffer: u32 = read(
            speaker,
            address(
                kAudioDevicePropertyBufferFrameSize,
                kAudioObjectPropertyScopeGlobal,
                0,
            ),
        )
        .unwrap_or(0);
        println!(
            "output {:?}: transport {}, source {}, rate {out_rate}, latency {out_latency}, safety offset {out_safety}, buffer {buffer}",
            name(speaker).unwrap_or_default(),
            fourcc(transport(speaker).unwrap_or(0)),
            out_source.map_or("none".to_owned(), fourcc),
        );
        let in_format = input_format(microphone).map_err(|e| e.to_string()).unwrap();
        println!(
            "input {:?}: transport {}, source {}, rate {}, latency {}",
            name(microphone).unwrap_or_default(),
            fourcc(transport(microphone).unwrap_or(0)),
            in_source.map_or("none".to_owned(), fourcc),
            in_format.sample_rate,
            in_format.latency_frames
        );
        let volume = Volume::find(speaker);
        let main_has = has(
            speaker,
            address(
                kAudioDevicePropertyVolumeScalar,
                kAudioObjectPropertyScopeOutput,
                kAudioObjectPropertyElementMain,
            ),
        );
        println!(
            "volume elements {:?} (main has {main_has}), found {:?}, dB {:?}, muted {:?}",
            volume.elements,
            volume.found,
            volume.decibels(),
            read::<u32>(
                speaker,
                address(
                    kAudioDevicePropertyMute,
                    kAudioObjectPropertyScopeOutput,
                    kAudioObjectPropertyElementMain
                )
            )
        );
        let built_in = transport(speaker).ok() == Some(kAudioDeviceTransportTypeBuiltIn)
            && out_source == Some(SPEAKER)
            && uid(speaker).ok().as_deref() == Some(SPEAKER_UID);
        let mic_built_in = transport(microphone).ok() == Some(kAudioDeviceTransportTypeBuiltIn)
            && in_source == Some(MICROPHONE);
        if !built_in || !mic_built_in || volume.elements.is_empty() {
            println!(
                "not the built-in speaker and microphone with a volume to turn ({built_in}, {mic_built_in}): stop"
            );
            return;
        }
        *FOUND.lock().unwrap() = Some((
            speaker,
            volume
                .elements
                .iter()
                .copied()
                .zip(volume.found.iter().copied())
                .collect(),
        ));
        volume.set(LOUD);
        write(
            speaker,
            address(
                kAudioDevicePropertyBufferFrameSize,
                kAudioObjectPropertyScopeGlobal,
                0,
            ),
            BUFFER,
        );
        thread::sleep(Duration::from_millis(300));
        let addresses: Vec<AudioObjectPropertyAddress> = volume
            .elements
            .iter()
            .flat_map(|&e| {
                [
                    address(
                        kAudioDevicePropertyVolumeScalar,
                        kAudioObjectPropertyScopeOutput,
                        e,
                    ),
                    address(
                        kAudioDevicePropertyVolumeDecibels,
                        kAudioObjectPropertyScopeOutput,
                        e,
                    ),
                ]
            })
            .collect();
        for at in &addresses {
            unsafe {
                AudioObjectAddPropertyListener(
                    speaker,
                    NonNull::from(at),
                    Some(told),
                    ptr::null_mut(),
                )
            };
        }
        let mut tone = Box::new(Tone {
            phase: 0.0,
            rate: out_rate,
            latency: f64::from(out_latency) / out_rate * 1e9,
        });
        let mut id: AudioDeviceIOProcID = None;
        unsafe {
            AudioDeviceCreateIOProcID(
                speaker,
                Some(play),
                (&raw mut *tone).cast(),
                NonNull::from(&mut id),
            );
            AudioDeviceStart(speaker, id);
        }
        let in_rate = in_format.sample_rate;
        let in_latency = f64::from(in_format.latency_frames) / in_rate * 1e9;
        let heard = InputProc::start(microphone, move |cycle| {
            let mut held = HEARD.lock().unwrap();
            let start = held.0.len();
            held.1
                .push((start, nanos_of(cycle.time.mHostTime) - in_latency));
            for frame in cycle.samples.chunks_exact(cycle.channels) {
                held.0.push(frame[0]);
            }
        })
        .map_err(|e| e.to_string())
        .unwrap();
        thread::sleep(Duration::from_millis(1_500));
        let mut sets = Vec::new();
        for turn in 0..TURNS {
            let to = if turn % 2 == 0 { QUIET } else { LOUD };
            sets.push((now(), to, volume.decibels()));
            volume.set(to);
            thread::sleep(Duration::from_millis(1_500));
        }
        drop(heard);
        unsafe {
            AudioDeviceStop(speaker, id);
            AudioDeviceDestroyIOProcID(speaker, id);
        }
        for at in &addresses {
            unsafe {
                AudioObjectRemovePropertyListener(
                    speaker,
                    NonNull::from(at),
                    Some(told),
                    ptr::null_mut(),
                )
            };
        }
        let after_db = volume.decibels();
        drop(volume);
        println!("volume restored to {:?}", Volume::find(speaker).found);
        drop(tone);

        let written = WRITTEN.lock().unwrap().clone();
        let sounding = SOUNDING.lock().unwrap().clone();
        let (samples, packets) = HEARD.lock().unwrap().clone();
        let told = TOLD.lock().unwrap().clone();
        wav(&out.join("mic.wav"), &samples, in_rate as u32);
        let mut csv = fs::File::create(out.join("turns.csv")).unwrap();
        let mut emit = |line: String| {
            println!("{line}");
            writeln!(csv, "{line}").unwrap();
        };
        let frame_time = |index: usize| {
            let at = packets.partition_point(|p| p.0 <= index).max(1) - 1;
            packets[at].1 + (index - packets[at].0) as f64 * 1e9 / in_rate
        };
        let window = 48usize;
        let hop = window / 4;
        let level: Vec<f64> = samples
            .chunks_exact(hop)
            .collect::<Vec<_>>()
            .windows(4)
            .map(|four| {
                let sum: f64 = four
                    .iter()
                    .flat_map(|c| c.iter())
                    .map(|&s| f64::from(s) * f64::from(s))
                    .sum();
                10.0 * (sum / window as f64 + 1e-20).log10()
            })
            .collect();
        let level_at = |t: f64| {
            (0..samples.len())
                .step_by(hop)
                .position(|i| frame_time(i) >= t)
                .unwrap_or(0)
        };
        let per_ms = in_rate / hop as f64 / 1e3;
        emit(format!(
            "# written {} sounding {} heard {} frames at {in_rate} Hz, notices {}, buffer asked {BUFFER}",
            written.len(),
            sounding.len(),
            samples.len(),
            told.len()
        ));
        emit(
            "turn,to,db_before,told_ms,heard_after_set_ms,heard_after_told_ms,lead_over_written,lead_over_sounding,written_ahead,ramp_ms,step_db"
                .to_owned(),
        );
        for (k, (set, to, db)) in sets.iter().enumerate() {
            let set = *set;
            let tell = told.iter().copied().find(|&n| n >= set).unwrap_or(f64::NAN);
            let start = level_at(set);
            let span = (600.0 * per_ms) as usize;
            let median = |range: std::ops::Range<usize>| {
                let mut v: Vec<f64> =
                    level[range.start.min(level.len())..range.end.min(level.len())].to_vec();
                v.sort_by(f64::total_cmp);
                v.get(v.len() / 2).copied().unwrap_or(f64::NAN)
            };
            let before = median(
                start.saturating_sub((300.0 * per_ms) as usize)
                    ..start.saturating_sub((20.0 * per_ms) as usize),
            );
            let after =
                median(start + (400.0 * per_ms) as usize..start + (1_000.0 * per_ms) as usize);
            let rising = after > before;
            let near = |frac: f64| {
                let goal = before + (after - before) * frac;
                (start..(start + span).min(level.len()))
                    .find(|&i| {
                        if rising {
                            level[i] > goal
                        } else {
                            level[i] < goal
                        }
                    })
                    .unwrap_or(start)
            };
            let crossed = near(0.5);
            let ramp = (near(0.9) as f64 - near(0.1) as f64) / per_ms;
            let heard = frame_time(crossed * hop + window / 2);
            let sounded = interp(&sounding, heard);
            let written_at_tell = step_of(&written, tell);
            let sounding_at_tell = interp(&sounding, tell);
            emit(format!(
                "{k},{to},{:.2},{:.2},{:.2},{:.2},{:.0},{:.0},{:.0},{ramp:.2},{:.1}",
                db.first().copied().unwrap_or(f32::NAN),
                (tell - set) / 1e6,
                (heard - set) / 1e6,
                (heard - tell) / 1e6,
                sounded - written_at_tell,
                sounded - sounding_at_tell,
                written_at_tell - sounding_at_tell,
                after - before,
            ));
        }
        println!("dB at the end {after_db:?}, notices {}", told.len());
    }
}
