use musetric_dsp::{
    page_window::{
        Aim, Placement, TakePages, Window, playing_pages, resident_stem_pages, resident_take_pages,
    },
    player::Loop,
    render::StemLayout,
};

const RATE: f64 = 100.0;

fn pages_of_a_second(seconds: i64) -> StemLayout {
    StemLayout {
        frame_count: seconds * 100,
        page_starts: (0..seconds).map(|second| second * 100).collect(),
    }
}

fn at(frame: f64) -> Window {
    Window {
        frame,
        loop_span: None,
    }
}

#[test]
fn wants_four_seconds_behind_and_eight_ahead_nearest_first() {
    let layout = pages_of_a_second(60);
    let aim = Aim::new(at(1000.0), at(1000.0), RATE);
    let wanted = aim.wanted(&layout, &Placement::STEM);
    let mut sorted = wanted.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, (6..18).collect::<Vec<usize>>());
    assert_eq!(wanted[..6], [10, 9, 11, 8, 12, 7]);
}

#[test]
fn wraps_ahead_at_a_loops_end_and_pins_its_start() {
    let layout = pages_of_a_second(60);
    let target = Window {
        frame: 2400.0,
        loop_span: Some(Loop {
            from: 2000.0,
            to: 2500.0,
        }),
    };
    let wanted = Aim::new(target, target, RATE).wanted(&layout, &Placement::STEM);
    let mut sorted = wanted.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, (5..27).collect::<Vec<usize>>());
    assert_eq!(wanted[..4], [24, 23, 20, 25]);
}

#[test]
fn keeps_a_wider_window_and_the_window_played_last() {
    let layout = pages_of_a_second(60);
    let kept = Aim::new(at(1000.0), at(4000.0), RATE).kept(&layout, &Placement::STEM);
    let mut expected: Vec<usize> = (2..22).collect();
    expected.extend(40..48);
    assert_eq!(kept, expected);
}

#[test]
fn orders_asked_pages_by_their_distance_and_unknown_ones_last() {
    let layout = pages_of_a_second(60);
    let aim = Aim::new(at(1000.0), at(1000.0), RATE);
    assert_eq!(
        aim.order(&layout, &Placement::STEM, vec![99, 30, 9, 10]),
        [10, 9, 30, 99]
    );
}

#[test]
fn places_a_take_at_its_start_and_tempo_and_ends_it() {
    let layout = pages_of_a_second(5);
    let take = Placement::take(1000.0, 2.0, 500.0);
    let before = Aim::new(at(900.0), at(900.0), RATE).wanted(&layout, &take);
    let mut sorted = before.clone();
    sorted.sort_unstable();
    assert_eq!(sorted, [0, 1, 2, 3]);
    assert_eq!(
        Aim::new(at(3000.0), at(3000.0), RATE).wanted(&layout, &take),
        Vec::<usize>::new()
    );
    assert_eq!(playing_pages(3000.0, RATE, &layout, &take), None);
}

#[test]
fn gives_the_export_the_range_of_the_wanted_pages() {
    let layout = pages_of_a_second(60);
    let take = Placement::take(700.0, 1.5, 3000.0);
    for frame in [0.0, 130.0, 999.0, 1000.0, 3550.0, 5999.0, 6400.0] {
        for place in [Placement::STEM, take] {
            let mut wanted = Aim::new(at(frame), at(frame), RATE).wanted(&layout, &place);
            wanted.sort_unstable();
            let range = playing_pages(frame, RATE, &layout, &place);
            let expected = wanted
                .first()
                .zip(wanted.last())
                .map(|(first, last)| *first..*last + 1);
            assert_eq!(range, expected);
        }
    }
}

#[test]
fn reserves_slots_for_the_stems_and_the_takes() {
    assert_eq!(resident_stem_pages(&pages_of_a_second(60), RATE), 30);
    assert_eq!(resident_stem_pages(&pages_of_a_second(12), RATE), 12);
    let takes = [
        TakePages {
            count: 40,
            tempo: 1.0,
        },
        TakePages {
            count: 30,
            tempo: 0.5,
        },
    ];
    assert_eq!(resident_take_pages(&takes, 200.0, RATE), 37);
    assert_eq!(resident_take_pages(&takes[..1], 200.0, RATE), 19);
    assert_eq!(resident_take_pages(&[], 200.0, RATE), 0);
}
