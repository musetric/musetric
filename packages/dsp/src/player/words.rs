use std::ops::RangeInclusive;

use crate::render::CHANNELS;

use super::{
    Ack, CHUNK_FRAMES, Command, Event, Latency, Loop, Motion, PlayRange, PlayheadLine, Setting,
    Shape, Tap, Transport,
    kinds::{PlayerCommandKind, PlayerEventKind, PlayerMotionKind},
};

const TEMPO: RangeInclusive<f64> = 0.2..=2.0;
const TRANSPOSE: RangeInclusive<i32> = -6..=6;
const OCTAVE: RangeInclusive<i32> = -1..=1;
const NO_TAP: f64 = -1.0;
const RECORDING_HEADER_WORDS: usize = 5;
pub const PLAYER_EVENT_CAPACITY_WORDS: usize = RECORDING_HEADER_WORDS + CHANNELS * CHUNK_FRAMES;

const COMMAND_KINDS: [PlayerCommandKind; 18] = [
    PlayerCommandKind::Play,
    PlayerCommandKind::Stop,
    PlayerCommandKind::SetFrozen,
    PlayerCommandKind::Seek,
    PlayerCommandKind::SetLatency,
    PlayerCommandKind::SetOutputOffset,
    PlayerCommandKind::SetRange,
    PlayerCommandKind::StartRecording,
    PlayerCommandKind::Mount,
    PlayerCommandKind::Unmount,
    PlayerCommandKind::FlushRecording,
    PlayerCommandKind::SetTempo,
    PlayerCommandKind::SetTranspose,
    PlayerCommandKind::SetVoice,
    PlayerCommandKind::SetVolumes,
    PlayerCommandKind::SetRecordingVolume,
    PlayerCommandKind::MoveRun,
    PlayerCommandKind::SetLimiter,
];

fn command_kind(word: f64) -> Option<PlayerCommandKind> {
    COMMAND_KINDS
        .into_iter()
        .find(|kind| f64::from(*kind as u8).total_cmp(&word).is_eq())
}

fn event_kind(kind: PlayerEventKind) -> f64 {
    f64::from(kind as u8)
}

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

fn within(value: i32, range: &RangeInclusive<i32>) -> Option<i32> {
    range.contains(&value).then_some(value)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a gain is a float of JavaScript rounded to f32, as a Float32Array rounds it"
)]
fn gain(value: f64) -> Option<f32> {
    (value >= 0.0).then_some(value as f32)
}

fn setting(kind: PlayerCommandKind, fields: &[f64]) -> Option<Setting> {
    let set = match (kind, fields) {
        (PlayerCommandKind::SetTempo, &[tempo]) => {
            Setting::Tempo(TEMPO.contains(&tempo).then_some(tempo)?)
        }
        (PlayerCommandKind::SetTranspose, &[semitones]) => {
            Setting::Transpose(within(whole(semitones)?, &TRANSPOSE)?)
        }
        (PlayerCommandKind::SetVoice, &[octave, shifted]) => Setting::Voice {
            octave: within(whole(octave)?, &OCTAVE)?,
            shifted: flag(shifted)?,
        },
        (PlayerCommandKind::SetVolumes, &[lead, backing, instrumental]) => {
            Setting::Volumes([gain(lead)?, gain(backing)?, gain(instrumental)?])
        }
        (PlayerCommandKind::SetRecordingVolume, &[volume]) => {
            Setting::RecordingVolume(gain(volume)?)
        }
        (PlayerCommandKind::SetLimiter, &[enabled]) => Setting::Limiter {
            enabled: flag(enabled)?,
        },
        _ => return None,
    };
    Some(set)
}

fn transport(kind: PlayerCommandKind, fields: &[f64]) -> Option<Transport> {
    let order = match (kind, fields) {
        (PlayerCommandKind::Play, &[command, revision, total, input, pauses]) => Transport::Play {
            command,
            revision,
            latency: Latency::new(total, input)?,
            pauses,
        },
        (PlayerCommandKind::Stop, &[command, revision, frame]) => Transport::Stop {
            command,
            revision,
            frame,
        },
        (PlayerCommandKind::SetFrozen, &[command, frozen]) => Transport::SetFrozen {
            command,
            frozen: flag(frozen)?,
        },
        (PlayerCommandKind::Seek, &[command, revision, frame]) => Transport::Seek {
            command,
            revision,
            frame,
        },
        (PlayerCommandKind::SetRange, &[command, set, from, to, once, stopped, stop]) => {
            Transport::SetRange {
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
            }
        }
        (PlayerCommandKind::StartRecording, &[take, revision, total, input, frame, pass]) => {
            Transport::StartRecording {
                take,
                revision,
                latency: Latency::new(total, input)?,
                frame,
                pass: flag(pass)?,
                played: false,
            }
        }
        (PlayerCommandKind::FlushRecording, &[]) => Transport::FlushRecording,
        _ => Transport::Set(setting(kind, fields)?),
    };
    Some(order)
}

#[must_use]
pub fn command(words: &[f64]) -> Option<Command> {
    if !words.iter().all(|word| word.is_finite()) {
        return None;
    }
    let (&word, fields) = words.split_first()?;
    let kind = command_kind(word)?;
    let decoded = match (kind, fields) {
        (PlayerCommandKind::SetLatency, &[total, input]) => {
            Command::SetLatency(Latency::new(total, input)?)
        }
        (PlayerCommandKind::SetOutputOffset, &[offset]) => Command::SetOutputOffset(offset),
        (PlayerCommandKind::Mount, &[frame_count]) => Command::Mount { frame_count },
        (PlayerCommandKind::Unmount, &[]) => Command::Unmount,
        (PlayerCommandKind::MoveRun, &[run, shift]) => Command::MoveRun { run, shift },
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

fn motion(motion: Motion) -> f64 {
    let kind = match motion {
        Motion::Stopped => PlayerMotionKind::Stopped,
        Motion::Rolling => PlayerMotionKind::Rolling,
        Motion::Held => PlayerMotionKind::Held,
        Motion::Buffering => PlayerMotionKind::Buffering,
    };
    f64::from(kind as u8)
}

fn push_ack(words: &mut Vec<f64>, ack: &Ack) {
    words.extend_from_slice(&[
        event_kind(PlayerEventKind::Ack),
        ack.command,
        bit(ack.playing),
        motion(ack.motion),
        ack.frame,
        ack.revision,
        bit(ack.ended),
        bit(ack.glide),
        ack.pauses,
    ]);
}

fn push_line(words: &mut Vec<f64>, line: &PlayheadLine, command: f64) {
    words.extend_from_slice(&[
        event_kind(PlayerEventKind::Playhead),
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
    words.push(command);
}

pub fn event(words: &mut Vec<f64>, event: &Event, samples: &[f32]) {
    match event {
        Event::Ack(ack) => push_ack(words, ack),
        Event::Mounted => words.push(event_kind(PlayerEventKind::Mounted)),
        Event::Playhead { line, command } => push_line(words, line, *command),
        Event::RequestWindow { frame, loop_span } => {
            words.extend_from_slice(&[event_kind(PlayerEventKind::RequestWindow), *frame]);
            push_loop(words, *loop_span);
        }
        Event::RecordingStarted { take } => {
            words.extend_from_slice(&[event_kind(PlayerEventKind::RecordingStarted), *take]);
        }
        Event::RecordingChunk {
            sequence,
            start_frame,
            offset,
            first_sample,
            length,
        } => {
            words.extend_from_slice(&[
                event_kind(PlayerEventKind::RecordingChunk),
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
        Event::RecordingFlushed {
            sequence,
            active,
            tap,
        } => {
            words.extend_from_slice(&[
                event_kind(PlayerEventKind::RecordingFlushed),
                *sequence,
                bit(*active),
                tap.map_or(0.0, |found| found.start_frame),
                tap.map_or(NO_TAP, |found| found.offset),
            ]);
        }
        Event::RecordingPlayed {
            sequence,
            start_frame,
            offset,
            first_sample,
            length,
        } => {
            words.extend_from_slice(&[
                event_kind(PlayerEventKind::RecordingPlayed),
                *sequence,
                *start_frame,
                *offset,
                frames_to_f64(*length),
            ]);
            words.extend(
                samples[*first_sample..*first_sample + CHANNELS * *length]
                    .iter()
                    .map(|sample| f64::from(*sample)),
            );
        }
        Event::RecordingPassStarted => {
            words.push(event_kind(PlayerEventKind::RecordingPassStarted));
        }
        Event::RecordingPassEnded { complete } => {
            words.extend_from_slice(&[
                event_kind(PlayerEventKind::RecordingPassEnded),
                bit(*complete),
            ]);
        }
        Event::LoopTurned {
            revision,
            from,
            to,
            output_frame,
        } => {
            words.extend_from_slice(&[
                event_kind(PlayerEventKind::LoopTurned),
                *revision,
                *from,
                *to,
                *output_frame,
            ]);
        }
    }
}

const EVENT_KINDS: [PlayerEventKind; 11] = [
    PlayerEventKind::Ack,
    PlayerEventKind::Mounted,
    PlayerEventKind::Playhead,
    PlayerEventKind::RequestWindow,
    PlayerEventKind::RecordingStarted,
    PlayerEventKind::RecordingChunk,
    PlayerEventKind::RecordingFlushed,
    PlayerEventKind::RecordingPassStarted,
    PlayerEventKind::RecordingPassEnded,
    PlayerEventKind::LoopTurned,
    PlayerEventKind::RecordingPlayed,
];

fn kind_of_event(word: f64) -> Option<PlayerEventKind> {
    EVENT_KINDS
        .into_iter()
        .find(|kind| event_kind(*kind).total_cmp(&word).is_eq())
}

#[must_use]
pub fn event_length(words: &[f64]) -> Option<usize> {
    let (&word, fields) = words.split_first()?;
    let length = match kind_of_event(word)? {
        PlayerEventKind::Ack => 9,
        PlayerEventKind::Mounted | PlayerEventKind::RecordingPassStarted => 1,
        PlayerEventKind::Playhead => 14,
        PlayerEventKind::RequestWindow
        | PlayerEventKind::LoopTurned
        | PlayerEventKind::RecordingFlushed => 5,
        PlayerEventKind::RecordingStarted | PlayerEventKind::RecordingPassEnded => 2,
        PlayerEventKind::RecordingChunk => {
            RECORDING_HEADER_WORDS + usize::try_from(whole(*fields.get(3)?)?).ok()?
        }
        PlayerEventKind::RecordingPlayed => {
            RECORDING_HEADER_WORDS + CHANNELS * usize::try_from(whole(*fields.get(3)?)?).ok()?
        }
    };
    (length <= words.len()).then_some(length)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Place {
    Mounted,
    Told { playing: bool, frame: f64 },
    Heard(PlayheadLine),
}

#[must_use]
pub fn place(words: &[f64]) -> Option<Place> {
    let (&word, fields) = words.split_first()?;
    match (kind_of_event(word)?, fields) {
        (PlayerEventKind::Ack, &[_, playing, _, frame, ..]) => Some(Place::Told {
            playing: flag(playing)?,
            frame,
        }),
        (PlayerEventKind::Mounted, _) => Some(Place::Mounted),
        (PlayerEventKind::Playhead, _) => line(fields).map(Place::Heard),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Recorded<'words> {
    Started {
        take: f64,
    },
    Chunk {
        start_frame: f64,
        offset: f64,
        samples: &'words [f64],
    },
    Flushed {
        tap: Option<Tap>,
    },
    Played {
        start_frame: f64,
        offset: f64,
        samples: &'words [f64],
    },
}

#[must_use]
pub fn recorded(event: &[f64]) -> Option<Recorded<'_>> {
    let (&word, fields) = event.split_first()?;
    match (kind_of_event(word)?, fields) {
        (PlayerEventKind::RecordingStarted, &[take]) => Some(Recorded::Started { take }),
        (PlayerEventKind::RecordingChunk, [_, start_frame, offset, _, samples @ ..]) => {
            Some(Recorded::Chunk {
                start_frame: *start_frame,
                offset: *offset,
                samples,
            })
        }
        (PlayerEventKind::RecordingPlayed, [_, start_frame, offset, _, samples @ ..]) => {
            Some(Recorded::Played {
                start_frame: *start_frame,
                offset: *offset,
                samples,
            })
        }
        (PlayerEventKind::RecordingFlushed, &[_, _, start_frame, offset]) => {
            Some(Recorded::Flushed {
                tap: (offset >= 0.0).then_some(Tap {
                    start_frame,
                    offset,
                }),
            })
        }
        _ => None,
    }
}

fn line(fields: &[f64]) -> Option<PlayheadLine> {
    let &[
        heard,
        frame,
        revision,
        output_frame,
        start_output_frame,
        rate,
        end_frame,
        offset_set,
        offset,
        looped,
        from,
        to,
        _command,
    ] = fields
    else {
        return None;
    };
    Some(PlayheadLine {
        shape: if flag(heard)? {
            Shape::Heard
        } else {
            Shape::Held
        },
        frame,
        revision,
        output_frame,
        start_output_frame,
        rate,
        end_frame,
        output_offset: flag(offset_set)?.then_some(offset),
        loop_span: flag(looped)?.then_some(Loop { from, to }),
    })
}

#[must_use]
pub fn window_request(words: &[f64]) -> Option<(f64, Option<Loop>)> {
    match words {
        &[kind, frame, set, from, to] if kind_of_event(kind)? == PlayerEventKind::RequestWindow => {
            Some((frame, flag(set)?.then_some(Loop { from, to })))
        }
        _ => None,
    }
}
