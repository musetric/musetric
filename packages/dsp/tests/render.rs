#[cfg(test)]
mod tests {
    use std::f32::consts::PI;

    use musetric_dsp::{
        BoxedError,
        join::CrossedEdges,
        page_mix::{LoopRange, PageShape},
        render::{
            CHANNELS, Parts, Piece, QUANTUM, Quantum, Renderer, STEM_COUNT, Song, StemLayout,
            Target, TrackPages, lay_out, render_song,
        },
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const PAGE: usize = 4_096;
    const TAKE_PAGE: usize = 9_600;

    fn noise(frames: usize, seed: u32) -> Vec<f32> {
        let mut state = seed;
        (0..frames)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                f32::from(u16::try_from(state >> 16).unwrap()) / 65_536.0 - 0.5
            })
            .collect()
    }

    fn piece(song_start: f64, frames: usize, tempo: f64) -> Piece {
        Piece {
            song_start,
            tempo,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: STEM_COUNT,
            frame_count: frames,
        }
    }

    fn spans(pieces: &[Piece]) -> Vec<(f64, f64, usize)> {
        lay_out(&pieces.iter().collect::<Vec<_>>())
            .iter()
            .map(|segment| (segment.start, segment.end, segment.piece))
            .collect()
    }

    #[test]
    fn lets_a_later_piece_cover_the_middle_of_an_earlier_one() {
        assert_eq!(
            spans(&[piece(0.0, 100, 1.0), piece(40.0, 40, 0.5)]),
            [(0.0, 40.0, 0), (40.0, 60.0, 1), (60.0, 100.0, 0)]
        );
    }

    #[test]
    fn keeps_pieces_apart_when_they_do_not_touch() {
        assert_eq!(
            spans(&[piece(50.0, 10, 2.0), piece(0.0, 10, 1.0)]),
            [(0.0, 10.0, 1), (50.0, 70.0, 0)]
        );
    }

    fn stem_channels(stem: usize, frames: usize) -> Vec<Vec<f32>> {
        (0..CHANNELS)
            .map(|channel| noise(frames, u32::try_from(stem * 2 + channel + 1).unwrap()))
            .collect()
    }

    fn pages_of(frames: usize, page: usize) -> Vec<i64> {
        (0..frames)
            .step_by(page)
            .map(|start| i64::try_from(start).unwrap())
            .collect()
    }

    struct Tracks {
        stems: Vec<Vec<Vec<f32>>>,
        takes: Vec<Vec<f32>>,
        stem_page: usize,
        take_page: usize,
    }

    impl Tracks {
        fn new(frames: usize, takes: Vec<Vec<f32>>) -> Self {
            Self {
                stems: (0..STEM_COUNT)
                    .map(|stem| stem_channels(stem, frames))
                    .collect(),
                takes,
                stem_page: PAGE,
                take_page: TAKE_PAGE,
            }
        }

        fn silent(frames: usize, takes: Vec<Vec<f32>>) -> Self {
            Self {
                stems: vec![vec![vec![0.0; frames]; CHANNELS]; STEM_COUNT],
                takes,
                stem_page: PAGE,
                take_page: TAKE_PAGE,
            }
        }

        fn take_page(&self, track: usize) -> usize {
            self.take_page
                .min(self.takes[track - STEM_COUNT].len().max(1))
        }
    }

    impl TrackPages for Tracks {
        fn layout(&self, track: usize) -> StemLayout {
            if track >= STEM_COUNT {
                let frames = self.takes[track - STEM_COUNT].len();
                return StemLayout {
                    frame_count: i64::try_from(frames).unwrap(),
                    page_starts: pages_of(frames, self.take_page(track)),
                };
            }
            let frames = self.stems[track][0].len();
            StemLayout {
                frame_count: i64::try_from(frames).unwrap(),
                page_starts: pages_of(frames, self.stem_page),
            }
        }

        fn read(&mut self, track: usize, index: usize) -> Result<Vec<f32>, BoxedError> {
            if track >= STEM_COUNT {
                let samples = &self.takes[track - STEM_COUNT];
                let page = self.take_page(track);
                let start = index * page;
                return Ok(samples[start..(start + page).min(samples.len())].to_vec());
            }
            let channels = &self.stems[track];
            let start = index * self.stem_page;
            let end = (start + self.stem_page).min(channels[0].len());
            Ok(channels
                .iter()
                .flat_map(|channel| channel[start..end].iter().copied())
                .collect())
        }
    }

    fn render(tracks: &mut Tracks, song: &Song, parts: Parts) -> Vec<f32> {
        render_song(tracks, song, parts, &mut |_| true)
            .unwrap()
            .unwrap()
    }

    fn sung(song_start: f64, samples: &[f32], tempo: f64, track: usize) -> Piece {
        Piece {
            song_start,
            tempo,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: STEM_COUNT + track,
            frame_count: samples.len(),
        }
    }

    #[test]
    fn plays_a_take_at_its_own_tempo_exactly_as_it_was_sung() {
        for tempo in [0.5, 0.8, 1.1] {
            let raw = noise(usize::try_from(RATE).unwrap(), 9);
            let song = Song {
                sample_rate: RATE,
                frame_count: 120_000,
                volumes: [1.0; 3],
                target: Target {
                    tempo,
                    ..Target::ORIGINAL
                },
                recording_volume: 1.0,
                pieces: vec![sung(0.0, &raw, tempo, 0)],
            };
            let mut tracks = Tracks::silent(96_000, vec![raw.clone()]);
            let played = render(&mut tracks, &song, Parts::ALL);
            let left: Vec<f32> = played.iter().step_by(CHANNELS).copied().collect();
            assert_eq!(&left[..raw.len()], raw.as_slice(), "{tempo}");
        }
    }

    fn clicks(seconds: usize) -> Vec<f32> {
        let rate = usize::try_from(RATE).unwrap();
        let mut samples = vec![0.0; rate * seconds];
        for second in 0..seconds {
            for index in 0..64_u8 {
                samples[second * rate + usize::from(index)] = 0.8 * (1.0 - f32::from(index) / 64.0);
            }
        }
        samples
    }

    fn peak(samples: &[f32]) -> f32 {
        samples
            .iter()
            .fold(0.0, |peak: f32, value| peak.max(value.abs()))
    }

    fn click_peak(left: &[f32], center: usize) -> f32 {
        peak(&left[center - 2_400..center + 2_400])
    }

    #[test]
    fn keeps_the_first_moments_of_a_stretched_take() {
        let (long, short) = (clicks(4), clicks(2));
        let song = Song {
            sample_rate: RATE,
            frame_count: 300_000,
            volumes: [0.0; 3],
            target: Target {
                tempo: 0.8,
                transpose: -2,
                ..Target::ORIGINAL
            },
            recording_volume: 0.5,
            pieces: vec![
                sung(48_000.0, &long, 1.0, 0),
                sung(168_000.0, &short, 1.0, 1),
            ],
        };
        let mut tracks = Tracks::silent(240_000, vec![long, short]);
        let played = render(&mut tracks, &song, Parts::ALL);
        let left: Vec<f32> = played.iter().step_by(CHANNELS).copied().collect();
        let peaks: Vec<f32> = [60_000, 120_000, 180_000, 210_000, 270_000]
            .into_iter()
            .map(|center| click_peak(&left, center))
            .collect();
        let quietest = [peaks[1], peaks[2], peaks[4]]
            .into_iter()
            .fold(f32::MAX, f32::min);
        assert!(peaks[0] > quietest / 2.0, "{peaks:?}");
        assert!(peaks[3] > quietest / 2.0, "{peaks:?}");
    }

    #[test]
    fn starts_a_stretched_take_in_full_after_a_short_one() {
        for milliseconds in [20_u16, 40, 62, 80] {
            let between = 48 * usize::from(milliseconds);
            let takes = vec![noise(48_000, 31), noise(between, 32), noise(48_000, 33)];
            let last = 72_000 + between;
            let song = Song {
                sample_rate: RATE,
                frame_count: 240_000,
                volumes: [0.0; 3],
                target: Target {
                    tempo: 0.75,
                    ..Target::ORIGINAL
                },
                recording_volume: 1.0,
                pieces: vec![
                    sung(24_000.0, &takes[0], 1.0, 0),
                    sung(72_000.0, &takes[1], 1.0, 1),
                    sung(72_000.0 + 48.0 * f64::from(milliseconds), &takes[2], 1.0, 2),
                ],
            };
            let played = render(&mut Tracks::silent(180_000, takes), &song, Parts::TAKES);
            let until = last / 3 * 4 + 9_600;
            let quietest = played[36_000..until]
                .chunks(240)
                .map(peak)
                .fold(f32::MAX, f32::min);
            assert!(quietest > 0.1, "{milliseconds} ms: {quietest}");
        }
    }

    fn play_takes(target: Target, takes: Vec<Vec<f32>>, pieces: Vec<Piece>) -> Vec<f32> {
        let song = Song {
            sample_rate: RATE,
            frame_count: 240_000,
            volumes: [0.0; 3],
            target,
            recording_volume: 1.0,
            pieces,
        };
        render(&mut Tracks::silent(200_000, takes), &song, Parts::TAKES)
    }

    #[test]
    fn plays_takes_that_touch_as_the_one_take_they_make() {
        let (first, over) = (noise(90_000, 41), noise(30_000, 42));
        let mut whole = first.clone();
        whole[40_000..70_000].copy_from_slice(&over);
        for sung_tempo in [1.0, 0.8] {
            for target in targets() {
                let apart = play_takes(
                    target,
                    vec![first.clone(), over.clone()],
                    vec![
                        sung(20_000.0, &first, sung_tempo, 0),
                        sung(20_000.0 + 40_000.0 * sung_tempo, &over, sung_tempo, 1),
                    ],
                );
                let together = play_takes(
                    target,
                    vec![whole.clone()],
                    vec![sung(20_000.0, &whole, sung_tempo, 0)],
                );
                assert_eq!(apart, together, "{sung_tempo} {target:?}");
            }
        }
    }

    const SLOW_AND_HIGH: Target = Target {
        tempo: 0.8,
        transpose: 2,
        ..Target::ORIGINAL
    };

    fn tone(frames: u32) -> Vec<f32> {
        (0..frames)
            .map(|frame| {
                let turn = f32::from(u16::try_from(frame % 240).unwrap()) / 240.0;
                0.5 * libm::sinf(2.0 * PI * turn)
            })
            .collect()
    }

    fn bend(samples: &[f32]) -> f32 {
        samples
            .windows(3)
            .map(|near| (near[0] - 2.0f32.mul_add(near[1], -near[2])).abs())
            .fold(0.0, f32::max)
    }

    #[test]
    fn goes_through_a_join_that_a_tempo_puts_between_two_frames() {
        let tone = tone(90_000);
        for cut in 40_000..40_005_u32 {
            let start = (20_000.0 + f64::from(cut) * 0.8).round();
            let (first, second) = tone.split_at(usize::try_from(cut).unwrap());
            let played = play_takes(
                SLOW_AND_HIGH,
                vec![first.to_vec(), second.to_vec()],
                vec![sung(20_000.0, first, 0.8, 0), sung(start, second, 0.8, 1)],
            );
            let join = 25_000 + usize::try_from(cut).unwrap();
            let sharpest = bend(&played[join - 4_800..join + 4_800]);
            assert!(sharpest < 0.002, "{cut}: {sharpest}");
        }
    }

    fn play_a_take_raised_halfway(target: Target, take: Vec<f32>) -> Vec<f32> {
        let mut piece = sung(0.0, &take, 1.0, 0);
        let mut renderer = loaded_renderer(vec![take]);
        renderer.set_tempo(target.tempo);
        renderer.set_transpose(target.transpose);
        let (mut heard, mut output) = (Vec::new(), vec![0.0; CHANNELS * QUANTUM]);
        let step = target.tempo * song_frame_of(i64::try_from(QUANTUM).unwrap());
        for index in 0..200 {
            if index % 100 == 0 {
                piece.gain_db = f64::from(index / 100) * 6.0;
                renderer.set_takes(vec![piece]).unwrap();
            }
            let quantum = Quantum {
                frame: 0,
                take_frame: Some(step * f64::from(index)),
            };
            renderer.render_parts(Parts::TAKES, quantum, &mut output);
            heard.extend_from_slice(&output[..QUANTUM]);
        }
        heard
    }

    #[test]
    fn glides_to_the_new_gain_of_a_take_that_sounds() {
        for target in [Target::ORIGINAL, SLOW_AND_HIGH] {
            let heard = play_a_take_raised_halfway(target, tone(48_000));
            let sharpest = bend(&heard[40 * QUANTUM..]);
            assert!(sharpest < 0.01, "{target:?}: {sharpest}");
            let peak = |from: usize| {
                let sounding = heard[from * QUANTUM..(from + 20) * QUANTUM].iter();
                sounding.fold(0.0_f32, |most, sample| most.max(sample.abs()))
            };
            let raised = peak(180) / peak(60);
            assert!((raised - 1.995).abs() < 0.05, "{target:?}: {raised}");
        }
    }

    #[test]
    fn keeps_the_edges_of_a_take_whose_gain_is_corrected() {
        let first = tone(90_000);
        let mut over = vec![0.0; 30_000];
        let edges = CrossedEdges {
            rose: true,
            falls: true,
        };
        for (frame, sample) in over.iter_mut().enumerate() {
            let own = edges.own_share(i64::try_from(frame).unwrap(), 30_000);
            *sample = 1.5f32.mul_add(own, 1.0 - own) * first[40_000 + frame];
        }
        let corrected = Piece {
            gain_db: 8.0,
            correction_db: 8.0,
            take: 1,
            ..sung(60_000.0, &over, 1.0, 1)
        };
        let (before, after) = (first[..40_000].to_vec(), first[70_000..].to_vec());
        let laid = vec![sung(20_000.0, &first, 1.0, 0), corrected];
        let stored = vec![
            sung(20_000.0, &before, 1.0, 0),
            sung(90_000.0, &after, 1.0, 2),
            corrected,
        ];
        for (takes, pieces) in [
            (vec![first, over.clone()], laid),
            (vec![before, over, after], stored),
        ] {
            let heard = play_takes(Target::ORIGINAL, takes.clone(), pieces.clone());
            for end in [60_000, 90_000] {
                let sharpest = bend(&heard[end - 2_400..end + 2_400]);
                assert!(sharpest < 0.004, "{end}: {sharpest}");
            }
            let whole = heard[20_000..110_000].to_vec();
            let alone = vec![sung(20_000.0, &whole, 1.0, 0)];
            assert_eq!(
                play_takes(SLOW_AND_HIGH, takes, pieces),
                play_takes(SLOW_AND_HIGH, vec![whole], alone)
            );
        }
    }

    #[test]
    fn moves_a_take_without_a_break_at_its_edges() {
        let first = tone(120_000);
        let over = first[40_000..70_000].to_vec();
        let earlier = first[..40_000].to_vec();
        let later = first[70_000..].to_vec();
        let scenes = [
            (-4_900.0, Target::ORIGINAL, 4),
            (4_900.0, Target::ORIGINAL, 4),
            (-4_900.0, SLOW_AND_HIGH, 5),
            (4_900.0, SLOW_AND_HIGH, 5),
        ];
        for (moved, target, quarters) in scenes {
            let pieces = vec![
                sung(20_000.0, &earlier, 1.0, 0),
                sung(90_000.0, &later, 1.0, 1),
                Piece {
                    moved,
                    take: 1,
                    ..sung(60_000.0 + moved, &over, 1.0, 2)
                },
            ];
            let takes = vec![earlier.clone(), later.clone(), over.clone()];
            let played = play_takes(target, takes, pieces);
            for song_frame in [55_100, 60_000, 64_900, 85_100, 90_000, 94_900] {
                let edge = song_frame * quarters / 4;
                let sharpest = bend(&played[edge - 2_400..edge + 2_400]);
                assert!(sharpest < 0.004, "{moved} {target:?} at {edge}: {sharpest}");
            }
        }
    }

    fn scene_takes() -> Vec<Vec<f32>> {
        vec![noise(40_000, 11), noise(20_000, 12)]
    }

    fn scene(target: Target) -> Song {
        let takes = scene_takes();
        let mut transposed = sung(30_000.0, &takes[0], 0.8, 0);
        transposed.transpose = 2;
        transposed.octave = -1;
        Song {
            sample_rate: RATE,
            frame_count: 150_000,
            volumes: [0.8, 0.5, 1.25],
            target,
            recording_volume: 0.7,
            pieces: vec![transposed, sung(50_000.0, &takes[1], 1.0, 1)],
        }
    }

    fn voiced(tempo: f64, transpose: i32) -> [Target; 2] {
        [(0, false), (1, true)].map(|(voice_octave, voice_shifted)| Target {
            tempo,
            transpose,
            voice_octave,
            voice_shifted,
        })
    }

    fn targets() -> Vec<Target> {
        [1.0, 0.8]
            .into_iter()
            .flat_map(|tempo| {
                [0, -2]
                    .into_iter()
                    .flat_map(move |transpose| voiced(tempo, transpose))
            })
            .collect()
    }

    fn add(exported: &mut [f32], part: &[f32]) {
        if part.len() == exported.len() {
            for (sample, value) in exported.iter_mut().zip(part) {
                *sample += value;
            }
            return;
        }
        for (frame, value) in exported.as_chunks_mut::<CHANNELS>().0.iter_mut().zip(part) {
            for sample in frame {
                *sample += value;
            }
        }
    }

    fn export(tracks: &mut Tracks, song: &Song) -> Vec<f32> {
        let mut exported = render(tracks, song, Parts::SONG);
        if !song.pieces.is_empty() {
            add(&mut exported, &render(tracks, song, Parts::TAKES));
        }
        if song.target.voice_shifted && song.target.voice_octave != 0 {
            add(&mut exported, &render(tracks, song, Parts::LEAD));
        }
        exported
    }

    #[test]
    fn exports_by_its_parts_what_the_player_renders_quantum_by_quantum() {
        let mut tracks = Tracks::new(120_000, scene_takes());
        for target in targets() {
            let song = scene(target);
            let played = render(&mut tracks, &song, Parts::ALL);
            let exported = export(&mut tracks, &song);
            let equal = played
                .iter()
                .zip(&exported)
                .all(|(left, right)| left.to_bits() == right.to_bits());
            assert!(equal, "{target:?}");
            assert!(played.iter().any(|sample| *sample != 0.0), "{target:?}");
        }
    }

    #[test]
    fn plays_each_take_at_the_gain_of_its_piece() {
        let takes = scene_takes();
        let at = |target: Target, gains: [f64; 2]| {
            let mut pieces = vec![
                sung(30_000.0, &takes[0], 1.0, 0),
                sung(50_000.0, &takes[1], 1.0, 1),
            ];
            for (piece, gain_db) in pieces.iter_mut().zip(gains) {
                piece.gain_db = gain_db;
            }
            (
                pieces.iter().map(Piece::gain).collect::<Vec<_>>(),
                play_takes(target, takes.clone(), pieces),
            )
        };
        let level = |samples: &[f32]| {
            samples
                .iter()
                .map(|sample| sample * sample)
                .sum::<f32>()
                .sqrt()
        };
        for (target, spans) in [
            (Target::ORIGINAL, [32_000..48_000, 52_000..68_000]),
            (SLOW_AND_HIGH, [40_000..60_000, 65_000..85_000]),
        ] {
            let (_, plain) = at(target, [0.0, 0.0]);
            let (gains, gained) = at(target, [12.0, -6.0]);
            assert!((gains[0] - 3.981_071_7).abs() < 1e-6, "{gains:?}");
            assert!((gains[1] - 0.501_187_2).abs() < 1e-6, "{gains:?}");
            for (span, gain) in spans.into_iter().zip(gains) {
                let heard = level(&gained[span.clone()]) / level(&plain[span]);
                assert!((heard / gain - 1.0).abs() < 0.05, "{target:?}: {heard}");
            }
        }
    }

    const SONG_FRAMES: usize = 240_000;
    const STEM_PAGE: usize = 30_000;
    const WINDOW_FRAMES: f64 = 96_000.0;

    struct Player {
        renderer: Renderer,
        tracks: Tracks,
        pieces: Vec<Piece>,
        resident: Vec<Vec<bool>>,
        range: Option<LoopRange>,
        window: f64,
    }

    fn load(renderer: &mut Renderer, tracks: &mut Tracks, track: usize, index: usize) {
        let samples = tracks.read(track, index).unwrap();
        let layout = tracks.layout(track);
        let end = layout
            .page_starts
            .get(index + 1)
            .copied()
            .unwrap_or(layout.frame_count);
        let frames = usize::try_from(end - layout.page_starts[index]).unwrap();
        renderer
            .mixer()
            .page_input(PageShape {
                track,
                index,
                frames,
                channels: samples.len() / frames,
            })
            .unwrap()
            .copy_from_slice(&samples);
    }

    fn sung_takes() -> (Vec<Vec<f32>>, Vec<Piece>) {
        let samples = vec![noise(60_000, 21), noise(30_000, 22), noise(50_000, 23)];
        let pieces = vec![
            sung(20_000.0, &samples[0], 1.0, 0),
            sung(50_000.0, &samples[1], 1.0, 1),
            sung(110_000.0, &samples[2], 0.8, 2),
        ];
        (samples, pieces)
    }

    fn lay_out_track(renderer: &mut Renderer, tracks: &Tracks, track: usize) -> usize {
        let layout = tracks.layout(track);
        renderer
            .mixer()
            .set_track(track, layout.frame_count, &layout.page_starts)
            .unwrap();
        layout.page_starts.len()
    }

    fn load_stem(renderer: &mut Renderer, tracks: &mut Tracks, stem: usize) {
        for index in 0..lay_out_track(renderer, tracks, stem) {
            load(renderer, tracks, stem, index);
        }
    }

    fn wanted_pages(layout: &StemLayout, piece: Piece, song_frame: f64, window: f64) -> Vec<bool> {
        let into = |at: f64| (at - piece.song_start) / piece.tempo;
        let (from, to) = (into(song_frame - window), into(song_frame + window));
        let ends = layout
            .page_starts
            .iter()
            .skip(1)
            .copied()
            .chain([layout.frame_count]);
        layout
            .page_starts
            .iter()
            .zip(ends)
            .map(|(start, end)| song_frame_of(*start) < to && song_frame_of(end) > from)
            .collect()
    }

    fn keep_pages(player: &mut Player, take: usize, wanted: &[bool]) {
        let track = player.pieces[take].track;
        for (index, want) in wanted.iter().copied().enumerate() {
            let held = player.resident[take][index];
            if want && !held {
                load(&mut player.renderer, &mut player.tracks, track, index);
            } else if held && !want {
                player.renderer.mixer().drop_page(track, index).unwrap();
            }
            player.resident[take][index] = want;
        }
    }

    impl Player {
        fn open(take_page: usize) -> Self {
            let (samples, pieces) = sung_takes();
            let mut tracks = Tracks::new(SONG_FRAMES, samples);
            tracks.stem_page = STEM_PAGE;
            tracks.take_page = take_page;
            let mut renderer = Renderer::new(RATE);
            renderer.set_volumes(&[0.8, 0.5, 1.25]);
            renderer.set_recording_volume(0.7);
            for stem in 0..STEM_COUNT {
                load_stem(&mut renderer, &mut tracks, stem);
            }
            let resident = pieces
                .iter()
                .map(|piece| vec![false; lay_out_track(&mut renderer, &tracks, piece.track)])
                .collect();
            renderer.set_takes(pieces.clone()).unwrap();
            Self {
                renderer,
                tracks,
                resident,
                pieces,
                range: None,
                window: if take_page < SONG_FRAMES {
                    WINDOW_FRAMES
                } else {
                    f64::INFINITY
                },
            }
        }

        fn song_frame(&self, frame: i64) -> i64 {
            self.range.map_or(frame, |range| range.song_frame(frame))
        }

        fn feed(&mut self, frame: i64) {
            let song_frame = song_frame_of(self.song_frame(frame));
            for take in 0..self.pieces.len() {
                let piece = self.pieces[take];
                let layout = self.tracks.layout(piece.track);
                let wanted = wanted_pages(&layout, piece, song_frame, self.window);
                keep_pages(self, take, &wanted);
            }
        }

        fn play(&mut self, from: i64, quanta: usize) -> Vec<u32> {
            self.renderer.reset();
            let mut frame = from;
            let mut output = vec![0.0; CHANNELS * QUANTUM];
            let mut bits = Vec::with_capacity(quanta * CHANNELS * QUANTUM);
            for _ in 0..quanta {
                self.feed(frame);
                assert!(self.renderer.ready(frame), "{frame}");
                let quantum = Quantum {
                    frame,
                    take_frame: Some(song_frame_of(self.song_frame(frame))),
                };
                let processed = self.renderer.render(quantum, &mut output);
                bits.extend(output.iter().map(|sample| sample.to_bits()));
                frame += i64::try_from(processed).unwrap();
            }
            bits
        }

        fn set_loop(&mut self, from: i64, to: i64) {
            let range = LoopRange {
                from,
                to,
                end: to,
                cycle: true,
            };
            self.range = Some(range);
            self.renderer.set_range(Some(range));
            self.renderer.refill();
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of a song is far below the f64 mantissa"
    )]
    const fn song_frame_of(frame: i64) -> f64 {
        frame as f64
    }

    fn run(player: &mut Player) -> Vec<u32> {
        let mut bits = player.play(10_000, 400);
        bits.extend(player.play(108_000, 200));
        bits.extend(player.play(52_000, 120));
        player.set_loop(40_000, 125_000);
        bits.extend(player.play(100_000, 900));
        bits
    }

    #[test]
    fn plays_paged_takes_to_the_bits_of_one_page_per_piece_through_seeks_and_a_loop() {
        let whole = run(&mut Player::open(SONG_FRAMES));
        let paged = run(&mut Player::open(TAKE_PAGE));
        assert_eq!(whole.len(), paged.len());
        let parted = whole
            .iter()
            .zip(&paged)
            .position(|(left, right)| left != right);
        assert_eq!(parted, None);
        assert!(whole.iter().any(|sample| f32::from_bits(*sample) != 0.0));
    }

    fn play_a_loop(target: Target, frames_turn: bool) -> Vec<u32> {
        let mut tracks = Tracks::new(SONG_FRAMES, Vec::new());
        tracks.stem_page = STEM_PAGE;
        let mut renderer = Renderer::new(RATE);
        renderer.set_volumes(&[0.8, 0.5, 1.25]);
        for stem in 0..STEM_COUNT {
            load_stem(&mut renderer, &mut tracks, stem);
        }
        renderer.set_tempo(target.tempo);
        renderer.set_transpose(target.transpose);
        renderer.set_voice(target.voice_octave, target.voice_shifted);
        let range = LoopRange {
            from: 40_000,
            to: 60_000,
            end: 60_000,
            cycle: true,
        };
        renderer.set_range(Some(range));
        renderer.reset();
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut bits = Vec::new();
        let mut frame = 50_000;
        for _ in 0..600 {
            let quantum = Quantum {
                frame: if frames_turn {
                    range.song_frame(frame)
                } else {
                    frame
                },
                take_frame: None,
            };
            let processed = renderer.render(quantum, &mut output);
            bits.extend(output.iter().map(|sample| sample.to_bits()));
            frame += i64::try_from(processed).unwrap();
        }
        bits
    }

    #[test]
    fn goes_on_with_the_stretch_through_a_turn_of_the_loop() {
        for (tempo, transpose, voice_shifted) in [(0.8, 0, false), (1.25, -2, true), (1.0, 3, true)]
        {
            let target = Target {
                tempo,
                transpose,
                voice_octave: 1,
                voice_shifted,
            };
            let turned = play_a_loop(target, true);
            let straight = play_a_loop(target, false);
            let parted = turned
                .iter()
                .zip(&straight)
                .position(|(left, right)| left != right);
            assert_eq!(parted, None, "{target:?}");
            assert!(turned.iter().any(|sample| f32::from_bits(*sample) != 0.0));
        }
    }

    const TURN_FROM: f64 = 40_000.0;
    const TURN_TO: f64 = 60_000.0;
    const TURN_TEMPO: f64 = 0.75;

    struct Sung {
        take_frame: f64,
        bits: Vec<u32>,
    }

    fn loaded_renderer(takes: Vec<Vec<f32>>) -> Renderer {
        let count = takes.len();
        let mut tracks = Tracks::silent(SONG_FRAMES, takes);
        let mut renderer = Renderer::new(RATE);
        for stem in 0..STEM_COUNT {
            load_stem(&mut renderer, &mut tracks, stem);
        }
        for track in STEM_COUNT..STEM_COUNT + count {
            for index in 0..lay_out_track(&mut renderer, &tracks, track) {
                load(&mut renderer, &mut tracks, track, index);
            }
        }
        renderer
    }

    fn sing_takes(looped: bool, pieces: Vec<Piece>, from: f64) -> Vec<Sung> {
        let samples = vec![noise(80_000, 31), noise(30_000, 32)];
        let mut renderer = loaded_renderer(samples);
        renderer.set_takes(pieces).unwrap();
        renderer.set_tempo(TURN_TEMPO);
        renderer.set_transpose(3);
        if looped {
            renderer.set_range(Some(LoopRange {
                from: 40_000,
                to: 60_000,
                end: 60_000,
                cycle: true,
            }));
        }
        renderer.reset();
        let step = TURN_TEMPO * song_frame_of(i64::try_from(QUANTUM).unwrap());
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut take_frame = from;
        (0..400)
            .map(|_| {
                let quantum = Quantum {
                    frame: 0,
                    take_frame: Some(take_frame),
                };
                renderer.render_parts(Parts::TAKES, quantum, &mut output);
                let sung = Sung {
                    take_frame,
                    bits: output.iter().map(|sample| sample.to_bits()).collect(),
                };
                take_frame += step;
                if looped && take_frame >= TURN_TO {
                    take_frame -= TURN_TO - TURN_FROM;
                }
                sung
            })
            .collect()
    }

    #[test]
    fn primes_a_take_for_the_turn_of_the_loop_as_for_its_start_in_the_song() {
        let take = sung(10_000.0, &noise(80_000, 31), 1.0, 0);
        let other_key = |song_start: f64| Piece {
            transpose: 1,
            ..sung(song_start, &noise(30_000, 32), 1.0, 1)
        };
        let after = other_key(TURN_TO);
        let turned = sing_takes(true, vec![take, after], 50_000.0);
        let cover = other_key(10_000.0);
        let entered = sing_takes(false, vec![take, cover], 50_000.0 - (TURN_TO - TURN_FROM));
        let turns: Vec<usize> = (1..turned.len())
            .filter(|quantum| turned[*quantum].take_frame < turned[quantum - 1].take_frame)
            .collect();
        assert!(turns.len() >= 2, "{turns:?}");
        let looped = turns[0]..turns[1] - 1;
        for quantum in looped.clone() {
            assert_eq!(turned[quantum].take_frame, entered[quantum].take_frame);
            assert_eq!(
                turned[quantum].bits, entered[quantum].bits,
                "quantum {quantum}"
            );
        }
        assert!(
            looped
                .flat_map(|quantum| turned[quantum].bits.iter())
                .any(|sample| f32::from_bits(*sample) != 0.0)
        );
    }

    #[test]
    fn holds_for_a_missing_take_page() {
        let mut player = Player::open(TAKE_PAGE);
        player.feed(60_000);
        assert!(player.renderer.ready(60_000));
        let track = player.pieces[1].track;
        player.renderer.mixer().drop_page(track, 1).unwrap();
        assert!(!player.renderer.ready(60_000));
        assert!(player.renderer.ready(200_000));
        let mut silent = vec![1.0; QUANTUM];
        player
            .renderer
            .mixer()
            .read_track(track, 10_000, &mut silent);
        assert!(silent.iter().all(|sample| *sample == 0.0));
        load(&mut player.renderer, &mut player.tracks, track, 1);
        assert!(player.renderer.ready(60_000));
    }

    const BURST: usize = 480;
    const BURST_EVERY: usize = 19_200;
    const BURST_FLOOR: f64 = 0.01;
    const TIMING_TOLERANCE: f64 = 144.0;
    const SWITCH_FROM: f64 = 26_000.0;
    const SWITCHES: [f64; 3] = [46_800.0, 66_000.0, 85_200.0];
    const SWITCH_UNTIL: f64 = 104_400.0;

    fn bursts(frames: usize) -> Vec<f32> {
        let mut samples = vec![0.0; frames];
        for start in (4_800..frames - BURST).step_by(BURST_EVERY) {
            for index in 0..BURST {
                let at = f32::from(u16::try_from(index).unwrap());
                let window = libm::sinf(PI * at / 480.0).powi(2);
                samples[start + index] = window * libm::sinf(2.0 * PI * at / 48.0);
            }
        }
        samples
    }

    fn burst_centers(signal: &[f32]) -> Vec<f64> {
        let mut centers = Vec::new();
        let (mut weight, mut moment, mut quiet) = (0.0, 0.0, 0);
        for (index, sample) in signal.iter().enumerate() {
            let energy = f64::from(sample * sample);
            if energy > BURST_FLOOR {
                weight += energy;
                moment += energy * song_frame_of(i64::try_from(index).unwrap());
                quiet = 0;
                continue;
            }
            quiet += 1;
            if weight > 0.0 && quiet > BURST {
                centers.push(moment / weight);
                (weight, moment) = (0.0, 0.0);
            }
        }
        centers
    }

    fn chosen_at(take_frame: f64) -> usize {
        SWITCHES.iter().filter(|at| take_frame >= **at).count() % 2
    }

    fn switch_takes(target: Target) -> (Vec<f64>, Vec<f64>) {
        let samples = vec![bursts(110_000), bursts(110_000)];
        let pieces = [
            sung(10_000.0, &samples[0], 1.0, 0),
            sung(16_000.0, &samples[1], 1.0, 1),
        ];
        let sung_centers: Vec<Vec<f64>> = samples.iter().map(|take| burst_centers(take)).collect();
        let mut renderer = loaded_renderer(samples);
        renderer.set_tempo(target.tempo);
        renderer.set_transpose(target.transpose);
        let mut chosen = chosen_at(SWITCH_FROM);
        renderer.set_takes(vec![pieces[chosen]]).unwrap();
        renderer.reset();
        let step = target.tempo * song_frame_of(i64::try_from(QUANTUM).unwrap());
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut heard = Vec::new();
        let mut take_frame = SWITCH_FROM;
        while take_frame < SWITCH_UNTIL {
            if chosen_at(take_frame) != chosen {
                chosen = chosen_at(take_frame);
                renderer.set_takes(vec![pieces[chosen]]).unwrap();
            }
            let quantum = Quantum {
                frame: 0,
                take_frame: Some(take_frame),
            };
            renderer.render_parts(Parts::TAKES, quantum, &mut output);
            heard.extend_from_slice(&output[..QUANTUM]);
            take_frame += step;
        }
        let mut placed: Vec<f64> = pieces
            .iter()
            .zip(&sung_centers)
            .enumerate()
            .flat_map(|(take, (piece, centers))| {
                centers
                    .iter()
                    .map(|center| piece.song_start + center * piece.tempo)
                    .filter(move |song| {
                        (SWITCH_FROM..SWITCH_UNTIL).contains(song) && chosen_at(*song) == take
                    })
            })
            .map(|song| (song - SWITCH_FROM) / target.tempo)
            .collect();
        placed.sort_by(f64::total_cmp);
        (burst_centers(&heard), placed)
    }

    #[test]
    fn plays_each_take_where_it_was_sung_when_takes_switch_during_playback() {
        let stretched = Target {
            tempo: 0.8,
            transpose: -2,
            ..Target::ORIGINAL
        };
        for target in [Target::ORIGINAL, stretched] {
            let (heard, placed) = switch_takes(target);
            assert_eq!(
                heard.len(),
                placed.len(),
                "{target:?}: {heard:?} {placed:?}"
            );
            assert!(placed.len() >= 4, "{target:?}: {placed:?}");
            for (at, want) in heard.iter().zip(&placed) {
                assert!(
                    (at - want).abs() <= TIMING_TOLERANCE,
                    "{target:?}: {heard:?} {placed:?}"
                );
            }
        }
    }
}
