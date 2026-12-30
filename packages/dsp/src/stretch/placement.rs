const REACH_OF_INTERVAL: f32 = 1.5;
const HOLD_OF_INTERVAL: f32 = 2.0 / 3.0;
const ATTACK_OF_INTERVAL: f32 = 1.0 / 6.0;
const JOIN_OF_INTERVAL: f32 = 1.0 / 15.0;

#[expect(
    clippy::cast_precision_loss,
    reason = "a block is far below the f32 mantissa"
)]
fn to_float(value: usize) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a shift is a rounded part of an interval"
)]
fn to_frames(value: f32) -> isize {
    value as isize
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a place is held within a block"
)]
fn to_index(value: f32) -> usize {
    value as usize
}

#[derive(Clone, Copy)]
pub(crate) struct Reading {
    pub(crate) shift: isize,
    from: f32,
    to: f32,
    join: f32,
}

impl Reading {
    pub(crate) const WHOLE: Self = Self {
        shift: 0,
        from: f32::NEG_INFINITY,
        to: f32::INFINITY,
        join: 1.0,
    };

    pub(crate) fn is_whole(self, block: usize) -> bool {
        self.share(0.0) >= 1.0 && self.share(to_float(block)) >= 1.0
    }

    fn share(self, frame: f32) -> f32 {
        let entered = ((frame - self.from) / self.join + 0.5).clamp(0.0, 1.0);
        let left = ((self.to - frame) / self.join + 0.5).clamp(0.0, 1.0);
        entered * left
    }

    pub(crate) fn cut(self, weights: &mut [f32], past: usize) {
        let start = to_float(past);
        let length = to_float(weights.len());
        let entered = to_index((start + self.from + self.join).clamp(0.0, length));
        let leaving = to_index((start + self.to - self.join).clamp(0.0, length)).max(entered);
        let edges = [0..entered, leaving..weights.len()];
        for index in edges.into_iter().flatten() {
            weights[index] *= self.share(to_float(index) - start);
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Way {
    Stretched,
    Moved,
    Anew,
}

#[derive(Clone, Copy)]
pub(crate) struct Placement {
    pub(crate) reading: Reading,
    pub(crate) way: Way,
}

impl Placement {
    pub(crate) const STRETCHED: Self = Self {
        reading: Reading::WHOLE,
        way: Way::Stretched,
    };
}

#[derive(Clone, Copy)]
pub(crate) struct Distance {
    pub(crate) in_song: f32,
    pub(crate) heard: f32,
}

impl Distance {
    pub(crate) fn new(in_song: f32, slowness: f32) -> Self {
        Self {
            in_song,
            heard: in_song * slowness,
        }
    }
}

pub(crate) struct Placer {
    block: f32,
    middle: f32,
    interval: f32,
    reach: f32,
    hold: f32,
    attack: f32,
    join: f32,
}

impl Placer {
    pub(crate) fn new(block: usize, interval_frames: usize) -> Self {
        let interval = to_float(interval_frames);
        Self {
            block: to_float(block),
            middle: to_float(block / 2),
            interval,
            reach: REACH_OF_INTERVAL * interval,
            hold: HOLD_OF_INTERVAL * interval,
            attack: ATTACK_OF_INTERVAL * interval,
            join: JOIN_OF_INTERVAL * interval,
        }
    }

    pub(crate) const fn join(&self) -> f32 {
        self.join
    }

    fn hold_off(&self, behind: Option<Distance>, ahead: Option<Distance>) -> f32 {
        let least = behind.map_or(-self.interval, |stroke| self.hold - stroke.in_song);
        let most = ahead.map_or(self.interval, |stroke| stroke.in_song - self.hold);
        if least > most {
            return f32::midpoint(least, most);
        }
        0.0_f32.clamp(least, most)
    }

    fn reaches(&self, stroke: Distance) -> bool {
        stroke.heard <= self.reach && stroke.heard - stroke.in_song <= self.interval
    }

    pub(crate) fn place(&self, behind: Option<Distance>, ahead: Option<Distance>) -> Placement {
        let first = behind.filter(|stroke| stroke.heard < self.interval);
        let last = ahead.filter(|stroke| self.reaches(*stroke));
        let shift = match (first, last) {
            (Some(stroke), _) => stroke.heard - stroke.in_song,
            (None, Some(stroke)) => stroke.in_song - stroke.heard,
            (None, None) => self.hold_off(behind, ahead),
        }
        .clamp(-self.interval, self.interval)
        .round();
        let attack = first.map_or(self.attack, |_| 0.0);
        let cut = self.middle - shift - self.join / 2.0;
        let known = if shift > 0.0 {
            self.block - shift - self.join / 2.0
        } else {
            f32::INFINITY
        };
        Placement {
            reading: Reading {
                shift: to_frames(shift),
                from: behind.map_or(f32::NEG_INFINITY, |stroke| cut - stroke.in_song + attack),
                to: ahead.map_or(known, |stroke| known.min(cut + stroke.in_song)),
                join: self.join,
            },
            way: match (first, last) {
                (Some(_), _) => Way::Anew,
                (None, None) if shift.abs() < 1.0 => Way::Stretched,
                (None, _) => Way::Moved,
            },
        }
    }
}
