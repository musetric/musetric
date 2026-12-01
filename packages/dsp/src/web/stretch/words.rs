use crate::player::{
    Ack, Command, Event, Latency, Loop, Motion, PlayRange, PlayheadLine, RecordingView, Shape,
    Transport,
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

const ACK: f64 = 1.0;
const MOUNTED: f64 = 2.0;
const PLAYHEAD: f64 = 3.0;
const REQUEST_WINDOW: f64 = 4.0;
const RECORDING_START: f64 = 5.0;
const RECORDING_SEEK: f64 = 6.0;
const RECORDING_INPUT_RESET: f64 = 7.0;

fn flag(value: f64) -> Option<bool> {
    match value {
        0.0 => Some(false),
        1.0 => Some(true),
        _ => None,
    }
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
        (START_RECORDING, &[revision, total, input]) => Transport::StartRecording {
            revision,
            latency: Latency::new(total, input)?,
        },
        _ => return None,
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

fn push_view(words: &mut Vec<f64>, view: &RecordingView) {
    words.extend_from_slice(&[
        bit(view.playing),
        view.frame,
        view.pending_output,
        view.tempo,
    ]);
    push_loop(words, view.loop_span);
    words.push(view.input_latency);
}

pub(super) fn event(words: &mut Vec<f64>, event: &Event) {
    match event {
        Event::Ack(ack) => push_ack(words, ack),
        Event::Mounted => words.push(MOUNTED),
        Event::Playhead(line) => push_line(words, line),
        Event::RequestWindow { frame, loop_span } => {
            words.extend_from_slice(&[REQUEST_WINDOW, *frame]);
            push_loop(words, *loop_span);
        }
        Event::RecordingStart(view) => {
            words.push(RECORDING_START);
            push_view(words, view);
        }
        Event::RecordingSeek { frame, view } => {
            words.extend_from_slice(&[RECORDING_SEEK, *frame]);
            push_view(words, view);
        }
        Event::RecordingInputReset(view) => {
            words.push(RECORDING_INPUT_RESET);
            push_view(words, view);
        }
    }
}
