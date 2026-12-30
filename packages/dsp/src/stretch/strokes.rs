use std::{collections::VecDeque, iter::zip};

const LANES: usize = 8;
const LANES_PER_SECOND: u32 = 6000;
const HOPS_BEFORE: usize = 12;
const HOPS_AFTER: usize = 3;
const HOPS_BETWEEN: i64 = 30;
const EARLIER_RIVALS: i64 = 8;
const LATER_RIVALS: i64 = 2;
const RISE: f32 = 4.2;
const HOPS_OF_LOWEST_NOTE: i64 = 24;
const RISE_OVER_NOTE: f32 = 1.5;
const SILENT_SLOPE: f32 = 1e-8;
const START_OF_RISE: f32 = 0.2;
const HOPS_KEPT: usize = 256;
const STROKES_KEPT: usize = 16;

#[expect(
    clippy::cast_precision_loss,
    reason = "a hop is far below the f32 mantissa"
)]
fn to_float(value: usize) -> f32 {
    value as f32
}

fn to_signed(value: usize) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn energy_of_slopes(samples: &[f32]) -> f32 {
    let mut sums = [0.0_f32; LANES];
    let shifted = samples[1..].as_chunks::<LANES>().0;
    for (earlier, later) in zip(samples.as_chunks::<LANES>().0, shifted) {
        for (sum, (from, to)) in zip(&mut sums, zip(earlier, later)) {
            let slope = to - from;
            *sum += slope * slope;
        }
    }
    sums.iter().sum()
}

pub(crate) struct Heard<'song> {
    pub(crate) samples: &'song [f32],
    pub(crate) stride: usize,
    pub(crate) frames: usize,
    pub(crate) end: i64,
}

impl Heard<'_> {
    fn channels(&self) -> impl Iterator<Item = &[f32]> {
        let whole = self.samples.chunks_exact(self.stride);
        whole.map(|channel| &channel[..self.frames])
    }

    fn start(&self) -> i64 {
        self.end - to_signed(self.frames)
    }

    fn steepest(&self, from: usize, to: usize) -> f32 {
        self.channels()
            .flat_map(|channel| channel[from..to].windows(2))
            .fold(0.0, |most, pair| most.max((pair[1] - pair[0]).abs()))
    }
}

pub(crate) struct Strokes {
    hop: usize,
    energies: VecDeque<f32>,
    first_hop: i64,
    judged: i64,
    places: VecDeque<i64>,
}

impl Strokes {
    pub(crate) fn new(sample_rate: u32) -> Self {
        Self {
            hop: usize::try_from(sample_rate / LANES_PER_SECOND).unwrap_or(0) * LANES,
            energies: VecDeque::with_capacity(HOPS_KEPT),
            first_hop: 0,
            judged: 0,
            places: VecDeque::with_capacity(STROKES_KEPT),
        }
    }

    pub(crate) fn clear(&mut self) {
        self.energies.clear();
        self.places.clear();
    }

    pub(crate) fn around(&self, frame: i64) -> (Option<i64>, Option<i64>) {
        let after = self.places.partition_point(|place| *place <= frame);
        let behind = after.checked_sub(1).and_then(|last| self.places.get(last));
        (behind.copied(), self.places.get(after).copied())
    }

    pub(crate) fn listen(&mut self, heard: &Heard<'_>) {
        self.measure(heard);
        let ready = to_signed(self.energies.len().saturating_sub(HOPS_AFTER)) - LATER_RIVALS;
        for hop in self.judged..self.first_hop + ready {
            self.judged = hop + 1;
            if self.stands_out(hop) {
                self.keep(self.place_of(heard, hop));
            }
        }
    }

    fn next_hop(&self) -> i64 {
        self.first_hop + to_signed(self.energies.len())
    }

    fn start_of(&self, hop: i64, heard: &Heard<'_>) -> Option<usize> {
        usize::try_from(hop * to_signed(self.hop) - heard.start()).ok()
    }

    fn measure(&mut self, heard: &Heard<'_>) {
        let after_start = heard.start().div_euclid(to_signed(self.hop)) + 1;
        if self.energies.is_empty() || self.next_hop() < after_start {
            self.energies.clear();
            self.first_hop = after_start;
            self.judged = after_start + to_signed(HOPS_BEFORE);
        }
        while let Some(from) = self
            .start_of(self.next_hop(), heard)
            .filter(|from| from + self.hop <= heard.frames)
        {
            let energy = heard
                .channels()
                .map(|channel| energy_of_slopes(&channel[from - 1..from + self.hop]))
                .sum();
            if self.energies.len() == HOPS_KEPT {
                self.energies.pop_front();
                self.first_hop += 1;
            }
            self.energies.push_back(energy);
        }
    }

    fn mean(&self, from: i64, hops: usize) -> f32 {
        let start = usize::try_from(from - self.first_hop).unwrap_or(0);
        self.energies.range(start..start + hops).sum::<f32>() / to_float(hops)
    }

    fn rise(&self, hop: i64) -> f32 {
        let before = self.mean(hop - to_signed(HOPS_BEFORE), HOPS_BEFORE);
        self.mean(hop, HOPS_AFTER) / (before + SILENT_SLOPE * to_float(self.hop))
    }

    fn stands_out(&self, hop: i64) -> bool {
        let rise = self.rise(hop);
        let from = (hop - EARLIER_RIVALS).max(self.first_hop + to_signed(HOPS_BEFORE));
        rise > RISE
            && (from..=hop + LATER_RIVALS).all(|rival| self.rise(rival) <= rise)
            && self.rises_over_note(hop)
    }

    fn rises_over_note(&self, hop: i64) -> bool {
        let energy = self.mean(hop, HOPS_AFTER);
        let from = (hop - HOPS_OF_LOWEST_NOTE).max(self.first_hop);
        (from..=hop - to_signed(HOPS_AFTER))
            .all(|earlier| energy > RISE_OVER_NOTE * self.mean(earlier, HOPS_AFTER))
    }

    fn place_of(&self, heard: &Heard<'_>, hop: i64) -> i64 {
        let around = self.start_of(hop, heard).unwrap_or(0);
        let start = around.saturating_sub(2 * self.hop);
        let end = (around + 6 * self.hop).min(heard.frames);
        let before = heard.steepest(start.saturating_sub(5 * self.hop), start + 1);
        let rise = heard.steepest(start, end) - before;
        let begun =
            |frame: &usize| heard.steepest(*frame, frame + 2) > START_OF_RISE.mul_add(rise, before);
        let found = (start..end - 1).find(begun).unwrap_or(around);
        heard.start() + to_signed(found)
    }

    fn keep(&mut self, place: i64) {
        let nearest = HOPS_BETWEEN * to_signed(self.hop);
        if self
            .places
            .back()
            .is_some_and(|last| place - last < nearest)
        {
            return;
        }
        if self.places.len() == STROKES_KEPT {
            self.places.pop_front();
        }
        self.places.push_back(place);
    }
}
