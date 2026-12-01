use crate::player::{
    Ack, Command, Event, Latency, Loop, Motion, PlayRange, PlayheadLine, Shape, TakeView,
};

const PLAY: f64 = 1.0;
const STOP: f64 = 2.0;
const HOLD: f64 = 3.0;
const SEEK: f64 = 4.0;
const SET_LATENCY: f64 = 5.0;
const SET_OUTPUT_OFFSET: f64 = 6.0;
const SET_RANGE: f64 = 7.0;
const START_TAKE: f64 = 8.0;
const MOUNT: f64 = 9.0;
const UNMOUNT: f64 = 10.0;

const ACK: f64 = 1.0;
const MOUNTED: f64 = 2.0;
const PLAYHEAD: f64 = 3.0;
const REQUEST_WINDOW: f64 = 4.0;
const TAKE_START: f64 = 5.0;
const TAKE_SEEK: f64 = 6.0;
const TAKE_RESET: f64 = 7.0;

fn flag(value: f64) -> Option<bool> {
    match value {
        0.0 => Some(false),
        1.0 => Some(true),
        _ => None,
    }
}

const fn latency([total, input]: [f64; 2]) -> Latency {
    Latency { total, input }
}

pub(super) fn command(words: &[f64]) -> Option<Command> {
    let (&kind, fields) = words.split_first()?;
    let decoded = match (kind, fields) {
        (PLAY, &[command, revision, total, input]) => Command::Play {
            command,
            revision,
            latency: latency([total, input]),
        },
        (STOP, &[command, revision, frame]) => Command::Stop {
            command,
            revision,
            frame,
        },
        (HOLD, &[command, held]) => Command::Hold {
            command,
            held: flag(held)?,
        },
        (SEEK, &[command, revision, frame]) => Command::Seek {
            command,
            revision,
            frame,
        },
        (SET_LATENCY, &[total, input]) => Command::SetLatency(latency([total, input])),
        (SET_OUTPUT_OFFSET, &[offset]) => Command::SetOutputOffset(offset),
        (SET_RANGE, &[command, has, from, to, once, has_stop, stop]) => Command::SetRange {
            command,
            range: if flag(has)? {
                let span = Loop { from, to };
                Some(PlayRange::new(
                    span,
                    !flag(once)?,
                    flag(has_stop)?.then_some(stop),
                ))
            } else {
                None
            },
        },
        (START_TAKE, &[revision, total, input]) => Command::StartTake {
            revision,
            latency: latency([total, input]),
        },
        (MOUNT, &[frame_count]) => Command::Mount { frame_count },
        (UNMOUNT, &[]) => Command::Unmount,
        _ => return None,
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

fn push_view(words: &mut Vec<f64>, view: &TakeView) {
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
        Event::TakeStart(view) => {
            words.push(TAKE_START);
            push_view(words, view);
        }
        Event::TakeSeek { frame, view } => {
            words.extend_from_slice(&[TAKE_SEEK, *frame]);
            push_view(words, view);
        }
        Event::TakeReset(view) => {
            words.push(TAKE_RESET);
            push_view(words, view);
        }
    }
}
