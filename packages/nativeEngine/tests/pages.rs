#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Arc, Mutex,
            atomic::{AtomicUsize, Ordering},
            mpsc,
        },
        thread,
        time::{Duration, Instant},
    };

    use musetric_dsp::{
        BoxedError,
        page_window::Placement,
        player::{Command, PlayerCommandKind},
        render::{CHANNELS, QUANTUM, STEM_COUNT, StemLayout},
    };
    use musetric_native_engine::{
        Callback, open,
        pages::{Blob, Data, Failures, Feed, Laid, Loader, Masters, Order, Sound, Track},
    };

    const RATE: u32 = 48_000;
    const FRAMES: usize = 96_000;
    const WAV_HEADER_BYTES: usize = 44;
    const LEVEL: i16 = 8_192;
    const QUANTA: usize = 40;
    const PAGE_BYTES: u64 = 96_000;
    const PATIENCE: Duration = Duration::from_secs(10);
    const SETTLED: Duration = Duration::from_millis(200);

    struct Piece {
        reads: AtomicUsize,
    }

    impl Masters for Piece {
        fn read(&self, _blob: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            let mut wav = vec![0; WAV_HEADER_BYTES];
            for _ in 0..FRAMES {
                wav.extend_from_slice(&LEVEL.to_le_bytes());
            }
            let start = usize::try_from(from)?;
            let end = to.map_or(Ok(wav.len()), usize::try_from)?;
            Ok(wav[start..end.min(wav.len())].to_vec())
        }
    }

    #[derive(Default)]
    struct Kept(Mutex<Vec<String>>);

    impl Failures for Kept {
        fn failed(&self, reason: String) {
            self.0.lock().expect("the failures are kept").push(reason);
        }
    }

    #[derive(Default)]
    struct Shelf(Mutex<Vec<(String, u64)>>);

    impl Shelf {
        fn read(&self) -> Vec<(String, u64)> {
            self.0.lock().expect("the reads are kept").clone()
        }
    }

    impl Masters for Shelf {
        fn read(&self, blob: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
            let Blob::Piece { blob: name } = blob else {
                return Err("the shelf holds no masters".into());
            };
            let page = from / PAGE_BYTES;
            self.0
                .lock()
                .map_err(|_| "the reads are poisoned")?
                .push((name.clone(), page));
            let end = to.ok_or("a page has an end")?;
            Ok(vec![0; usize::try_from(end - from)?])
        }
    }

    fn kind(kind: PlayerCommandKind) -> f64 {
        f64::from(kind as u8)
    }

    fn frame_count() -> i64 {
        i64::try_from(FRAMES).expect("the frames fit i64")
    }

    fn laid(layout_revision: u64) -> Order {
        Order::Mount(Laid {
            tracks: vec![Track {
                track: 0,
                sound: Sound::Stored(Blob::Piece {
                    blob: "lead".to_owned(),
                }),
                layout: StemLayout {
                    frame_count: frame_count(),
                    page_starts: vec![0],
                },
                placement: Placement::STEM,
            }],
            layout_revision,
        })
    }

    fn wait_reads(piece: &Piece, reads: usize) {
        let started = Instant::now();
        while piece.reads.load(Ordering::SeqCst) < reads {
            assert!(started.elapsed() < PATIENCE, "the loader read no page");
            thread::yield_now();
        }
    }

    fn loudest(callback: &mut Callback, quanta: usize) -> f32 {
        let mut output = vec![0.0; QUANTUM * CHANNELS];
        let mut loudest = 0.0_f32;
        for _ in 0..quanta {
            callback.fill(&mut output);
            loudest = output
                .iter()
                .fold(loudest, |top, sample| top.max(sample.abs()));
        }
        loudest
    }

    #[test]
    fn a_page_read_under_an_older_layout_never_plays() {
        let engine = open(RATE);
        let mut callback = engine.callback;
        let data = Arc::new(Mutex::new(Data {
            control: engine.control,
            layout_revision: 2,
        }));
        {
            let mut held = data.lock().expect("the data are held");
            let control = &mut held.control;
            control.reserve(1, STEM_COUNT).expect("the room fits");
            control
                .set_track(0, frame_count(), vec![0])
                .expect("the track fits");
            control
                .apply(Command::Mount {
                    frame_count: f64::from(u32::try_from(FRAMES).expect("the frames fit u32")),
                })
                .expect("the mount fits");
        }
        let piece = Arc::new(Piece {
            reads: AtomicUsize::new(0),
        });
        let failures = Arc::new(Kept::default());
        let (orders, received) = mpsc::channel();
        let loader = Loader::new(
            Feed {
                masters: Arc::clone(&piece) as Arc<dyn Masters>,
                data: Arc::clone(&data),
                failures: Arc::clone(&failures) as Arc<dyn Failures>,
            },
            received,
            RATE,
        );
        let loading = thread::spawn(move || loader.run());

        orders.send(laid(1)).expect("the loader takes orders");
        wait_reads(&piece, 1);
        thread::sleep(SETTLED);
        data.lock()
            .expect("the data are held")
            .control
            .send_words(&[kind(PlayerCommandKind::Play), 1.0, 1.0, 0.0, 0.0, 0.0])
            .expect("the play fits");
        let stale = loudest(&mut callback, QUANTA);

        orders.send(laid(2)).expect("the loader takes orders");
        wait_reads(&piece, 2);
        let started = Instant::now();
        let mut current = loudest(&mut callback, 1);
        while current == 0.0 && started.elapsed() < SETTLED {
            thread::yield_now();
            current = loudest(&mut callback, 1);
        }

        orders.send(Order::Quit).expect("the loader takes orders");
        loading.join().expect("the loader ends");
        let refusals = data
            .lock()
            .expect("the data are held")
            .control
            .take_refusals();
        assert!(stale == 0.0, "a page of the older layout played at {stale}");
        assert!(current > 0.0, "the page of the current layout never played");
        assert!(refusals.is_empty(), "the engine refused {refusals:?}");
        assert!(
            failures.0.lock().expect("the failures are kept").is_empty(),
            "the loader failed"
        );
    }

    fn read_order(placements: [Placement; 2]) -> String {
        let shelf = Arc::new(Shelf::default());
        let engine = open(RATE);
        let (orders, received) = mpsc::channel();
        let tracks = ["lead", "other"].into_iter().zip(placements).enumerate();
        let mount = Laid {
            tracks: tracks
                .map(|(track, (name, placement))| Track {
                    track,
                    sound: Sound::Stored(Blob::Piece {
                        blob: name.to_owned(),
                    }),
                    layout: StemLayout {
                        frame_count: frame_count(),
                        page_starts: vec![0, 48_000],
                    },
                    placement,
                })
                .collect(),
            layout_revision: 0,
        };
        let mut control = engine.control;
        control.reserve(4, STEM_COUNT).expect("the room fits");
        for track in 0..2 {
            control
                .set_track(track, frame_count(), vec![0, 48_000])
                .expect("the track fits");
        }
        let failures = Arc::new(Kept::default());
        let loader = Loader::new(
            Feed {
                masters: Arc::clone(&shelf) as Arc<dyn Masters>,
                data: Arc::new(Mutex::new(Data {
                    control,
                    layout_revision: 0,
                })),
                failures: Arc::clone(&failures) as Arc<dyn Failures>,
            },
            received,
            RATE,
        );
        let loading = thread::spawn(move || loader.run());

        orders
            .send(Order::Mount(mount))
            .expect("the loader takes orders");
        let started = Instant::now();
        while shelf.read().len() < 4 && started.elapsed() < PATIENCE {
            thread::yield_now();
        }
        orders.send(Order::Quit).expect("the loader takes orders");
        loading.join().expect("the loader ends");

        assert!(
            failures.0.lock().expect("the failures are kept").is_empty(),
            "the loader failed"
        );
        let reads = shelf.read();
        let pages = reads.iter().map(|(name, page)| format!("{name} {page}"));
        pages.collect::<Vec<_>>().join(", ")
    }

    #[test]
    fn pages_are_read_by_their_distance_in_the_song_across_the_tracks() {
        let take = |song_start, tempo| Placement::take(song_start, tempo, 96_000.0);
        assert_eq!(
            read_order([Placement::STEM, Placement::STEM]),
            "lead 0, other 0, lead 1, other 1",
            "two stems"
        );
        assert_eq!(
            read_order([Placement::STEM, take(60_000.0, 1.0)]),
            "lead 0, lead 1, other 0, other 1",
            "a take that starts after the second page"
        );
        assert_eq!(
            read_order([Placement::STEM, take(40_000.0, 0.5)]),
            "lead 0, other 0, lead 1, other 1",
            "a slow take that starts before the second page"
        );
    }
}
