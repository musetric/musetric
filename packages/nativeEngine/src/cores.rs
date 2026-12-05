use std::{
    sync::atomic::{AtomicI32, Ordering},
    time::{Duration, Instant},
};

use musetric_dsp::player::Load;

const KEPT_FOR: Duration = Duration::from_secs(1);
const HELD_FOR: Duration = Duration::from_secs(10);
const REFUSALS: u32 = 2;
const CORE_WORDS: usize = 16;
const CORES_PER_WORD: usize = 64;

#[repr(C)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CoreSet([u64; CORE_WORDS]);

impl CoreSet {
    const NONE: Self = Self([0; CORE_WORDS]);
    const EVERY: Self = Self([u64::MAX; CORE_WORDS]);

    fn of(cores: &[Core], least: u32) -> Self {
        let mut set = Self::NONE;
        for core in cores.iter().filter(|core| core.capacity >= least) {
            if let Some(word) = set.0.get_mut(core.number / CORES_PER_WORD) {
                *word |= 1 << (core.number % CORES_PER_WORD);
            }
        }
        set
    }

    fn holds(&self, core: usize) -> bool {
        self.0
            .get(core / CORES_PER_WORD)
            .is_some_and(|word| word >> (core % CORES_PER_WORD) & 1 == 1)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Core {
    pub(crate) number: usize,
    pub(crate) capacity: u32,
}

pub(crate) trait Scheduler {
    fn bind(&self, thread: i32, cores: &CoreSet) -> bool;
}

pub(crate) struct Place {
    thread: AtomicI32,
    core: AtomicI32,
}

impl Place {
    const UNKNOWN: i32 = -1;

    pub(crate) const fn new() -> Self {
        Self {
            thread: AtomicI32::new(Self::UNKNOWN),
            core: AtomicI32::new(Self::UNKNOWN),
        }
    }

    pub(crate) fn note(&self, thread: i32, core: i32) {
        self.thread.store(thread, Ordering::Relaxed);
        self.core.store(core, Ordering::Relaxed);
    }

    fn thread(&self) -> Option<i32> {
        Some(self.thread.load(Ordering::Relaxed)).filter(|thread| *thread != Self::UNKNOWN)
    }

    fn forget_core(&self) {
        self.core.store(Self::UNKNOWN, Ordering::Relaxed);
    }

    fn core(&self) -> Option<usize> {
        usize::try_from(self.core.load(Ordering::Relaxed)).ok()
    }
}

struct Kept {
    thread: i32,
    load: Load,
    at: Instant,
    alone: bool,
}

pub(crate) struct FastCores {
    fast: CoreSet,
    fastest: CoreSet,
    refusals: u32,
    alone_since: Option<Instant>,
    kept: Option<Kept>,
}

impl FastCores {
    pub(crate) fn among(cores: &[Core]) -> Option<Self> {
        let most = cores.iter().map(|core| core.capacity).max()?;
        Some(Self {
            fast: CoreSet::of(cores, most / 2),
            fastest: CoreSet::of(cores, most),
            refusals: 0,
            alone_since: None,
            kept: None,
        })
    }

    pub(crate) fn keep(&mut self, place: &Place, load: Load, scheduler: &impl Scheduler) {
        let Some(thread) = place.thread() else {
            return;
        };
        if load == Load::Idle || self.held() {
            self.refusals = 0;
        }
        let refused = self.refused(thread, place);
        self.refusals += u32::from(refused);
        if self.holds(thread, load) && !refused {
            return;
        }
        let alone = load == Load::Stretched
            && !refused
            && self.refusals < REFUSALS
            && scheduler.bind(thread, &self.fastest);
        if !alone {
            let cores = match load {
                Load::Idle => &CoreSet::EVERY,
                Load::Plain | Load::Stretched => &self.fast,
            };
            scheduler.bind(thread, cores);
        }
        place.forget_core();
        let at = Instant::now();
        self.alone_since = alone.then(|| self.alone_since.unwrap_or(at));
        self.kept = Some(Kept {
            thread,
            load,
            at,
            alone,
        });
    }

    fn held(&self) -> bool {
        self.alone_since
            .is_some_and(|since| since.elapsed() >= HELD_FOR)
    }

    fn holds(&self, thread: i32, load: Load) -> bool {
        self.kept.as_ref().is_some_and(|kept| {
            (kept.thread, kept.load) == (thread, load)
                && (load == Load::Idle || kept.at.elapsed() < KEPT_FOR)
        })
    }

    fn refused(&self, thread: i32, place: &Place) -> bool {
        self.kept
            .as_ref()
            .filter(|kept| kept.alone && kept.thread == thread)
            .and_then(|_| place.core())
            .is_some_and(|core| !self.fastest.holds(core))
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::Cell, time::Duration};

    use musetric_dsp::player::Load;

    use super::{Core, CoreSet, FastCores, HELD_FOR, KEPT_FOR, Place, Scheduler};

    const THREAD: i32 = 7;
    const SLOW: usize = 0;
    const MIDDLE: usize = 4;
    const FASTEST: usize = 7;
    const ALONE: [bool; 3] = [false, false, true];
    const FAST: [bool; 3] = [false, true, true];
    const EVERY: [bool; 3] = [true, true, true];

    const fn core(number: usize, capacity: u32) -> Core {
        Core { number, capacity }
    }

    fn cores() -> Vec<Core> {
        let slow = (0..4).map(|number| core(number, 325));
        let middle = (4..7).map(|number| core(number, 828));
        slow.chain(middle).chain([core(FASTEST, 1_024)]).collect()
    }

    struct Kernel {
        bound: Cell<CoreSet>,
        allowed: CoreSet,
        isolates: bool,
    }

    impl Kernel {
        fn isolate(&self) {
            if !self.bound.get().holds(MIDDLE) {
                self.bound.set(CoreSet::EVERY);
            }
        }
    }

    impl Scheduler for Kernel {
        fn bind(&self, _thread: i32, cores: &CoreSet) -> bool {
            let allowed = (0..=FASTEST).any(|core| cores.holds(core) && self.allowed.holds(core));
            if allowed {
                self.bound.set(*cores);
            }
            if self.isolates {
                self.isolate();
            }
            allowed
        }
    }

    struct Scene {
        cores: FastCores,
        place: Place,
        kernel: Kernel,
    }

    impl Scene {
        fn new() -> Self {
            Self {
                cores: FastCores::among(&cores()).expect("the phone has cores"),
                place: Place::new(),
                kernel: Kernel {
                    bound: Cell::new(CoreSet::EVERY),
                    allowed: CoreSet::EVERY,
                    isolates: false,
                },
            }
        }

        fn run(&mut self, core: usize, load: Load) -> [bool; 3] {
            let number = i32::try_from(core).expect("a core fits i32");
            self.place.note(THREAD, number);
            self.cores.keep(&self.place, load, &self.kernel);
            let bound = self.kernel.bound.get();
            [SLOW, MIDDLE, FASTEST].map(|held| bound.holds(held))
        }

        fn pass(&mut self, time: Duration) {
            if let Some(kept) = &mut self.cores.kept {
                kept.at -= time;
            }
            if let Some(since) = &mut self.cores.alone_since {
                *since -= time;
            }
        }
    }

    #[test]
    fn gives_every_core_back_while_the_player_rests() {
        let mut scene = Scene::new();
        assert_eq!(scene.run(SLOW, Load::Plain), FAST);
        assert_eq!(scene.run(MIDDLE, Load::Stretched), ALONE);
        assert_eq!(scene.run(FASTEST, Load::Idle), EVERY);
    }

    #[test]
    fn leaves_a_fastest_core_that_the_system_switches_off_until_the_song_rests() {
        let mut scene = Scene::new();
        for _ in 0..2 {
            for _ in 0..2 {
                assert_eq!(scene.run(MIDDLE, Load::Stretched), ALONE);
                assert_eq!(scene.run(FASTEST, Load::Stretched), ALONE);
                scene.kernel.isolate();
                assert_eq!(scene.run(SLOW, Load::Stretched), FAST);
                scene.pass(KEPT_FOR);
            }
            assert_eq!(scene.run(MIDDLE, Load::Stretched), FAST);
            scene.pass(HELD_FOR);
            assert_eq!(scene.run(MIDDLE, Load::Stretched), FAST);
            assert_eq!(scene.run(MIDDLE, Load::Idle), EVERY);
        }
    }

    #[test]
    fn leaves_a_fastest_core_that_is_off_when_it_is_asked_for() {
        let mut scene = Scene::new();
        scene.kernel.isolates = true;
        let mut slow = 0;
        for _ in 0..500 {
            let core = if scene.kernel.bound.get().holds(SLOW) {
                slow += 1;
                SLOW
            } else {
                MIDDLE
            };
            scene.run(core, Load::Stretched);
            scene.pass(Duration::from_millis(20));
        }
        assert_eq!(slow, 3, "the first look and one after each of two refusals");
    }

    #[test]
    fn forgets_a_refusal_once_the_fastest_core_has_held() {
        let mut scene = Scene::new();
        for _ in 0..4 {
            assert_eq!(scene.run(MIDDLE, Load::Stretched), ALONE);
            assert_eq!(scene.run(FASTEST, Load::Stretched), ALONE);
            scene.pass(HELD_FOR);
            assert_eq!(scene.run(FASTEST, Load::Stretched), ALONE);
            assert_eq!(scene.run(SLOW, Load::Stretched), FAST);
            scene.pass(KEPT_FOR);
        }
    }

    #[test]
    fn takes_the_fastest_core_again_after_the_background() {
        let mut scene = Scene::new();
        let every = scene.kernel.allowed;
        for _ in 0..4 {
            assert_eq!(scene.run(FASTEST, Load::Stretched), ALONE);
            scene.pass(HELD_FOR);
            scene.kernel.allowed = CoreSet::of(&cores()[..4], 0);
            for _ in 0..4 {
                scene.run(SLOW, Load::Stretched);
                scene.pass(KEPT_FOR);
            }
            scene.kernel.allowed = every;
        }
    }

    #[test]
    fn keeps_the_numbers_of_the_cores_across_a_gap() {
        let few = [core(0, 325), core(5, 1_024)];
        let found = FastCores::among(&few).expect("the phone has cores");
        assert_eq!(
            [0, 1, 5].map(|number| found.fast.holds(number)),
            [false, false, true]
        );
    }
}
