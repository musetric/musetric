use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

pub mod window;
mod words;

use crate::{
    page_mix::PageShape,
    player::{CHUNK_FRAMES, INPUT_CHANNELS, Input, Player, Roll},
    render::{CHANNELS, Piece, QUANTUM},
};

const WORDS_RESERVE: usize = 4_096;

struct Handle {
    player: Player,
    words: Vec<f64>,
    input: Vec<f32>,
    roll: Option<Roll>,
}

thread_local! {
    static PLAYERS: RefCell<Vec<Handle>> = const { RefCell::new(Vec::new()) };
}

fn with_handle<Value>(handle: usize, act: impl FnOnce(&mut Handle) -> Value) -> Value {
    PLAYERS.with_borrow_mut(|players| act(&mut players[handle]))
}

fn with_player<Value>(handle: usize, act: impl FnOnce(&mut Player) -> Value) -> Value {
    with_handle(handle, |found| act(&mut found.player))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a transpose or an octave from JavaScript is a small whole number"
)]
const fn to_semitones(value: f64) -> i32 {
    value as i32
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a track or a frame count from JavaScript is a whole number that is not negative"
)]
const fn to_count(value: f64) -> usize {
    value as usize
}

fn piece_of([track, song_start, tempo, transpose, octave, frame_count]: &[f64; 6]) -> Piece {
    Piece {
        song_start: *song_start,
        tempo: *tempo,
        transpose: to_semitones(*transpose),
        octave: to_semitones(*octave),
        track: to_count(*track),
        frame_count: to_count(*frame_count),
    }
}

#[wasm_bindgen(js_name = openPlayer)]
#[must_use]
pub fn open_player(sample_rate: u32) -> usize {
    PLAYERS.with_borrow_mut(|players| {
        players.push(Handle {
            player: Player::new(sample_rate),
            words: Vec::with_capacity(WORDS_RESERVE),
            input: Vec::with_capacity(INPUT_CHANNELS * QUANTUM),
            roll: None,
        });
        players.len() - 1
    })
}

#[wasm_bindgen(js_name = setPlayerTrack)]
#[must_use]
pub fn set_player_track(
    handle: usize,
    track: usize,
    frame_count: usize,
    page_starts: &[u32],
) -> bool {
    let starts: Vec<i64> = page_starts.iter().copied().map(i64::from).collect();
    let Ok(frames) = i64::try_from(frame_count) else {
        return false;
    };
    with_player(handle, |player| {
        player
            .renderer()
            .mixer()
            .set_track(track, frames, &starts)
            .is_ok()
    })
}

#[wasm_bindgen(js_name = setPlayerTakes)]
#[must_use]
pub fn set_player_recordings(handle: usize, fields: &[f64]) -> bool {
    let (rows, rest) = fields.as_chunks::<6>();
    let pieces = rows.iter().map(piece_of).collect();
    rest.is_empty() && with_player(handle, |player| player.renderer().set_takes(pieces).is_ok())
}

#[wasm_bindgen(js_name = playerPageInput)]
#[must_use]
pub fn player_page_input(handle: usize, track: usize, index: usize, sample_count: usize) -> usize {
    with_player(handle, |player| {
        let mixer = player.renderer().mixer();
        let Some(frames) = mixer.page_frames(track, index) else {
            return 0;
        };
        if frames == 0 || !sample_count.is_multiple_of(frames) {
            return 0;
        }
        let shape = PageShape {
            track,
            index,
            frames,
            channels: sample_count / frames,
        };
        mixer
            .page_input(shape)
            .map_or(0, |input| input.as_ptr().addr())
    })
}

#[wasm_bindgen(js_name = reservePlayerPages)]
pub fn reserve_player_pages(handle: usize, count: usize) {
    with_player(handle, |player| {
        player.renderer().mixer().reserve_pages(count);
    });
}

#[wasm_bindgen(js_name = dropPlayerPage)]
pub fn drop_player_page(handle: usize, track: usize, index: usize) {
    with_player(handle, |player| {
        player.renderer().mixer().drop_page(track, index).ok();
    });
}

#[wasm_bindgen(js_name = setPlayerVolumes)]
pub fn set_player_volumes(handle: usize, volumes: &[f32]) {
    with_player(handle, |player| player.renderer().set_volumes(volumes));
}

#[wasm_bindgen(js_name = setPlayerTempo)]
pub fn set_player_tempo(handle: usize, tempo: f64) {
    with_player(handle, |player| player.renderer().set_tempo(tempo));
}

#[wasm_bindgen(js_name = setPlayerTranspose)]
pub fn set_player_transpose(handle: usize, semitones: i32) {
    with_player(handle, |player| player.renderer().set_transpose(semitones));
}

#[wasm_bindgen(js_name = setPlayerVoice)]
pub fn set_player_voice(handle: usize, octave: i32, shifted: bool) {
    with_player(handle, |player| {
        player.renderer().set_voice(octave, shifted);
    });
}

#[wasm_bindgen(js_name = setPlayerRecordingVolume)]
pub fn set_player_recording_volume(handle: usize, volume: f32) {
    with_player(handle, |player| {
        player.renderer().set_recording_volume(volume);
    });
}

#[wasm_bindgen(js_name = resetPlayer)]
pub fn reset_player(handle: usize) {
    with_player(handle, |player| player.renderer().reset());
}

#[wasm_bindgen(js_name = refillPlayer)]
pub fn refill_player(handle: usize) {
    with_player(handle, |player| player.renderer().refill());
}

#[wasm_bindgen(js_name = playerOutput)]
#[must_use]
pub fn player_output(handle: usize) -> usize {
    with_player(handle, |player| player.output().as_ptr().addr())
}

#[wasm_bindgen(js_name = setMetronomeBeats)]
pub fn set_metronome_beats(handle: usize, beats: &[i32], downbeats: &[u8]) {
    with_player(handle, |player| {
        player
            .metronome()
            .set_beats(beats.to_vec(), downbeats.to_vec());
    });
}

#[wasm_bindgen(js_name = setMetronome)]
pub fn set_metronome(handle: usize, enabled: bool, volume: f64) {
    with_player(handle, |player| player.set_metronome(enabled, volume));
}

#[wasm_bindgen(js_name = applyPlayer)]
#[must_use]
pub fn apply_player(handle: usize, at: f64, command: &[f64]) -> bool {
    let Some(decoded) = words::command(command) else {
        return false;
    };
    with_player(handle, |player| player.apply(at, decoded));
    true
}

#[wasm_bindgen(js_name = playerInput)]
#[must_use]
pub fn player_input(handle: usize, frames: usize) -> usize {
    with_handle(handle, |found| {
        found.input.resize(INPUT_CHANNELS * frames, 0.0);
        found.input.as_ptr().addr()
    })
}

fn read_input(input: &[f32], frames: usize, channels: usize) -> Result<Option<Input<'_>>, ()> {
    if channels == 0 {
        return Ok(None);
    }
    if input.len() != INPUT_CHANNELS * frames {
        return Err(());
    }
    let (left, right) = input.split_at(frames);
    match channels {
        1 => Ok(Some(Input::mono(left))),
        2 => Input::stereo(left, right).map(Some).ok_or(()),
        _ => Err(()),
    }
}

#[wasm_bindgen(js_name = beginPlayerQuantum)]
#[must_use]
pub fn begin_player_quantum(
    handle: usize,
    at: f64,
    frames: usize,
    channels: usize,
) -> Option<bool> {
    with_handle(handle, |found| {
        let Handle {
            player,
            input,
            roll,
            ..
        } = found;
        let read = read_input(input, frames, channels).ok()?;
        *roll = player.begin_quantum(at, frames, read);
        Some(roll.is_some())
    })
}

#[wasm_bindgen(js_name = endPlayerQuantum)]
#[must_use]
pub fn end_player_quantum(handle: usize) -> bool {
    with_handle(handle, |found| {
        let Some(roll) = found.roll.take() else {
            return false;
        };
        found.player.end_quantum(roll);
        true
    })
}

#[wasm_bindgen(js_name = playerChannels)]
#[must_use]
pub fn player_channels() -> usize {
    CHANNELS
}

#[wasm_bindgen(js_name = playerInputChannels)]
#[must_use]
pub fn player_input_channels() -> usize {
    INPUT_CHANNELS
}

#[wasm_bindgen(js_name = playerChunkFrames)]
#[must_use]
pub fn player_chunk_frames() -> usize {
    CHUNK_FRAMES
}

#[wasm_bindgen(js_name = takePlayerEvents)]
#[must_use]
pub fn take_player_events(handle: usize) -> usize {
    with_handle(handle, |found| {
        let Handle { player, words, .. } = found;
        words.clear();
        player.drain_events(|event, samples| words::event(words, event, samples));
        words.len()
    })
}

#[wasm_bindgen(js_name = playerEvents)]
#[must_use]
pub fn player_events(handle: usize) -> usize {
    with_handle(handle, |found| found.words.as_ptr().addr())
}
