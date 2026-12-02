use crate::player::{
    Ack, Command, Event, Latency, Loop, Motion, PlayRange, PlayheadLine, Setting, Shape, Transport,
};

const PLAY: f64 = 1.0;
const STOP: f64 = 2.0;
const SET_FROZEN: f64 = 3.0;
const SEEK: f64 = 4.0;
const SET_LATENCY: f64 = 5.0;
const SET_OUTPUT_OFFSET: f64 = 6.0;
const SET_RANGE: f64 = 7.0;
const START_RECORDING: f64 = 8.0;
const MOUNT: f64 = 9.0;
const UNMOUNT: f64 = 10.0;
const FLUSH_RECORDING: f64 = 11.0;
const SET_TEMPO: f64 = 12.0;
const SET_TRANSPOSE: f64 = 13.0;
const SET_VOICE: f64 = 14.0;
const SET_VOLUMES: f64 = 15.0;
const SET_RECORDING_VOLUME: f64 = 16.0;

const ACK: f64 = 1.0;
const MOUNTED: f64 = 2.0;
const PLAYHEAD: f64 = 3.0;
const REQUEST_WINDOW: f64 = 4.0;
const RECORDING_STARTED: f64 = 5.0;
const RECORDING_CHUNK: f64 = 6.0;
const RECORDING_FLUSHED: f64 = 7.0;
const RECORDING_PASS_STARTED: f64 = 8.0;
const RECORDING_PASS_ENDED: f64 = 9.0;

fn flag(value: f64) -> Option<bool> {
    match value {
        0.0 => Some(false),
        1.0 => Some(true),
        _ => None,
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a whole number of semitones or octaves within i32 is exact"
)]
fn whole(value: f64) -> Option<i32> {
    let fits = value.fract() == 0.0 && (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&value);
    fits.then_some(value as i32)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a gain is a float of JavaScript rounded to f32, as a Float32Array rounds it"
)]
const fn gain(value: f64) -> f32 {
    value as f32
}

fn setting(kind: f64, fields: &[f64]) -> Option<Setting> {
    let set = match (kind, fields) {
        (SET_TEMPO, &[tempo]) => Setting::Tempo(tempo),
        (SET_TRANSPOSE, &[semitones]) => Setting::Transpose(whole(semitones)?),
        (SET_VOICE, &[octave, shifted]) => Setting::Voice {
            octave: whole(octave)?,
            shifted: flag(shifted)?,
        },
        (SET_VOLUMES, &[lead, backing, instrumental]) => {
            Setting::Volumes([gain(lead), gain(backing), gain(instrumental)])
        }
        (SET_RECORDING_VOLUME, &[volume]) => Setting::RecordingVolume(gain(volume)),
        _ => return None,
    };
    Some(set)
}

fn transport(kind: f64, fields: &[f64]) -> Option<Transport> {
    let order = match (kind, fields) {
        (PLAY, &[command, revision, total, input]) => Transport::Play {
            command,
            revision,
            latency: Latency::new(total, input)?,
        },
        (STOP, &[command, revision, frame]) => Transport::Stop {
            command,
            revision,
            frame,
        },
        (SET_FROZEN, &[command, frozen]) => Transport::SetFrozen {
            command,
            frozen: flag(frozen)?,
        },
        (SEEK, &[command, revision, frame]) => Transport::Seek {
            command,
            revision,
            frame,
        },
        (SET_RANGE, &[command, set, from, to, once, stopped, stop]) => Transport::SetRange {
            command,
            range: if flag(set)? {
                let span = Loop { from, to };
                Some(PlayRange::new(
                    span,
                    !flag(once)?,
                    flag(stopped)?.then_some(stop),
                )?)
            } else {
                None
            },
        },
        (START_RECORDING, &[take, revision, total, input, frame, pass]) => {
            Transport::StartRecording {
                take,
                revision,
                latency: Latency::new(total, input)?,
                frame,
                pass: flag(pass)?,
            }
        }
        (FLUSH_RECORDING, &[]) => Transport::FlushRecording,
        _ => Transport::Set(setting(kind, fields)?),
    };
    Some(order)
}

pub(super) fn command(words: &[f64]) -> Option<Command> {
    if !words.iter().all(|word| word.is_finite()) {
        return None;
    }
    let (&kind, fields) = words.split_first()?;
    let decoded = match (kind, fields) {
        (SET_LATENCY, &[total, input]) => Command::SetLatency(Latency::new(total, input)?),
        (SET_OUTPUT_OFFSET, &[offset]) => Command::SetOutputOffset(offset),
        (MOUNT, &[frame_count]) => Command::Mount { frame_count },
        (UNMOUNT, &[]) => Command::Unmount,
        _ => Command::Transport(transport(kind, fields)?),
    };
    Some(decoded)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a chunk holds at most 256 samples, far below the f64 mantissa"
)]
const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

const fn bit(value: bool) -> f64 {
    if value { 1.0 } else { 0.0 }
}

fn push_loop(words: &mut Vec<f64>, span: Option<Loop>) {
    match span {
        Some(Loop { from, to }) => words.extend_from_slice(&[1.0, from, to]),
        None => words.extend_from_slice(&[0.0, 0.0, 0.0]),
    }
}

const fn motion(motion: Motion) -> f64 {
    match motion {
        Motion::Stopped => 0.0,
        Motion::Rolling => 1.0,
        Motion::Held => 2.0,
        Motion::Buffering => 3.0,
    }
}

fn push_ack(words: &mut Vec<f64>, ack: &Ack) {
    words.extend_from_slice(&[
        ACK,
        ack.command,
        bit(ack.playing),
        motion(ack.motion),
        ack.frame,
        ack.revision,
        bit(ack.ended),
        bit(ack.glide),
    ]);
}

fn push_line(words: &mut Vec<f64>, line: &PlayheadLine) {
    words.extend_from_slice(&[
        PLAYHEAD,
        bit(line.shape == Shape::Heard),
        line.frame,
        line.revision,
        line.output_frame,
        line.start_output_frame,
        line.rate,
        line.end_frame,
        bit(line.output_offset.is_some()),
        line.output_offset.unwrap_or(0.0),
    ]);
    push_loop(words, line.loop_span);
}

pub(super) fn event(words: &mut Vec<f64>, event: &Event, samples: &[f32]) {
    match event {
        Event::Ack(ack) => push_ack(words, ack),
        Event::Mounted => words.push(MOUNTED),
        Event::Playhead(line) => push_line(words, line),
        Event::RequestWindow { frame, loop_span } => {
            words.extend_from_slice(&[REQUEST_WINDOW, *frame]);
            push_loop(words, *loop_span);
        }
        Event::RecordingStarted { take } => words.extend_from_slice(&[RECORDING_STARTED, *take]),
        Event::RecordingChunk {
            sequence,
            start_frame,
            offset,
            first_sample,
            length,
        } => {
            words.extend_from_slice(&[
                RECORDING_CHUNK,
                *sequence,
                *start_frame,
                *offset,
                frames_to_f64(*length),
            ]);
            words.extend(
                samples[*first_sample..*first_sample + *length]
                    .iter()
                    .map(|sample| f64::from(*sample)),
            );
        }
        Event::RecordingFlushed { sequence, active } => {
            words.extend_from_slice(&[RECORDING_FLUSHED, *sequence, bit(*active)]);
        }
        Event::RecordingPassStarted => words.push(RECORDING_PASS_STARTED),
        Event::RecordingPassEnded { complete } => {
            words.extend_from_slice(&[RECORDING_PASS_ENDED, bit(*complete)]);
        }
    }
}
