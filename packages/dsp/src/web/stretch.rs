use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

mod words;

use crate::{
    page_mix::PageShape,
    player::{Player, Take},
    render::Piece,
};

const WORDS_RESERVE: usize = 256;

struct Handle {
    player: Player,
    words: Vec<f64>,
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

#[wasm_bindgen(js_name = openRenderer)]
#[must_use]
pub fn open_renderer(sample_rate: u32) -> usize {
    PLAYERS.with_borrow_mut(|players| {
        players.push(Handle {
            player: Player::new(sample_rate),
            words: Vec::with_capacity(WORDS_RESERVE),
        });
        players.len() - 1
    })
}

#[wasm_bindgen(js_name = setRendererTrack)]
#[must_use]
pub fn set_renderer_track(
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

#[wasm_bindgen(js_name = setRendererTakes)]
#[must_use]
pub fn set_renderer_takes(handle: usize, fields: &[f64]) -> bool {
    let (rows, rest) = fields.as_chunks::<6>();
    let pieces = rows.iter().map(piece_of).collect();
    rest.is_empty() && with_player(handle, |player| player.renderer().set_takes(pieces).is_ok())
}

#[wasm_bindgen(js_name = rendererPageInput)]
#[must_use]
pub fn renderer_page_input(
    handle: usize,
    track: usize,
    index: usize,
    sample_count: usize,
) -> usize {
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

#[wasm_bindgen(js_name = reserveRendererPages)]
pub fn reserve_renderer_pages(handle: usize, count: usize) {
    with_player(handle, |player| {
        player.renderer().mixer().reserve_pages(count);
    });
}

#[wasm_bindgen(js_name = dropRendererPage)]
pub fn drop_renderer_page(handle: usize, track: usize, index: usize) {
    with_player(handle, |player| {
        player.renderer().mixer().drop_page(track, index).ok();
    });
}

#[wasm_bindgen(js_name = setRendererVolumes)]
pub fn set_renderer_volumes(handle: usize, volumes: &[f32]) {
    with_player(handle, |player| player.renderer().set_volumes(volumes));
}

#[wasm_bindgen(js_name = setRendererTempo)]
pub fn set_renderer_tempo(handle: usize, tempo: f64) {
    with_player(handle, |player| player.renderer().set_tempo(tempo));
}

#[wasm_bindgen(js_name = setRendererTranspose)]
pub fn set_renderer_transpose(handle: usize, semitones: i32) {
    with_player(handle, |player| player.renderer().set_transpose(semitones));
}

#[wasm_bindgen(js_name = setRendererVoice)]
pub fn set_renderer_voice(handle: usize, octave: i32, shifted: bool) {
    with_player(handle, |player| {
        player.renderer().set_voice(octave, shifted);
    });
}

#[wasm_bindgen(js_name = setRendererRecordingVolume)]
pub fn set_renderer_recording_volume(handle: usize, volume: f32) {
    with_player(handle, |player| {
        player.renderer().set_recording_volume(volume);
    });
}

#[wasm_bindgen(js_name = resetRenderer)]
pub fn reset_renderer(handle: usize) {
    with_player(handle, |player| player.renderer().reset());
}

#[wasm_bindgen(js_name = refillRenderer)]
pub fn refill_renderer(handle: usize) {
    with_player(handle, |player| player.renderer().refill());
}

#[wasm_bindgen(js_name = rendererOutput)]
#[must_use]
pub fn renderer_output(handle: usize) -> usize {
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

#[wasm_bindgen(js_name = beginQuantum)]
#[must_use]
pub fn begin_quantum(handle: usize, at: f64, frames: usize) -> bool {
    with_player(handle, |player| {
        player.begin_quantum(at, frames) == Take::Input
    })
}

#[wasm_bindgen(js_name = endQuantum)]
#[must_use]
pub fn end_quantum(handle: usize) -> bool {
    with_player(handle, Player::end_quantum)
}

#[wasm_bindgen(js_name = takePlayerEvents)]
#[must_use]
pub fn take_player_events(handle: usize) -> usize {
    with_handle(handle, |found| {
        found.words.clear();
        for event in found.player.events() {
            words::event(&mut found.words, &event);
        }
        found.words.len()
    })
}

#[wasm_bindgen(js_name = playerEvents)]
#[must_use]
pub fn player_events(handle: usize) -> usize {
    with_handle(handle, |found| found.words.as_ptr().addr())
}

#[wasm_bindgen(js_name = setPlayerTake)]
pub fn set_player_take(handle: usize, active: bool, draining: bool) {
    with_player(handle, |player| {
        player.set_take(active, draining);
    });
}

#[wasm_bindgen(js_name = playerInputLatency)]
#[must_use]
pub fn player_input_latency(handle: usize) -> f64 {
    with_player(handle, |player| player.input_latency())
}
