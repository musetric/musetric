use std::{
    fs::{DirEntry, File, OpenOptions, create_dir_all, read, read_dir, remove_file, rename},
    io::{self, Write},
    panic::{set_hook, take_hook},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant, SystemTime},
};

use log::{Level, LevelFilter, Log, Metadata, Record};
use time::{
    Date, OffsetDateTime, format_description::BorrowedFormatItem, macros::format_description,
};

use crate::BoxedError;

const NAME_PREFIX: &str = "musetric-";
const EXTENSION: &str = "log";
const EARLIER: &str = "-earlier";
const KEPT_DAYS: u32 = 7;
const KEPT_AGE: Duration = Duration::from_hours(24 * KEPT_DAYS as u64);
const HALF_DAY_BYTES: u64 = 320 * 1024;
const HIDDEN_ROOT: &str = "<data>";
const LINE_LENGTH: usize = 2_000;
const REPEAT_SPAN: Duration = Duration::from_secs(10);
const OUR_TARGETS: [&str; 2] = ["musetric", "executor"];
const TIME: &[BorrowedFormatItem<'_>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
const DAY: &[BorrowedFormatItem<'_>] = format_description!("[year]-[month]-[day]");

pub(crate) struct Line<'line> {
    pub(crate) at: OffsetDateTime,
    pub(crate) level: Level,
    pub(crate) source: &'line str,
    pub(crate) text: &'line str,
}

struct OpenDay {
    day: Date,
    file: File,
    size: u64,
}

struct Repeated {
    line: String,
    at: Instant,
    times: u32,
}

#[derive(Default)]
struct Writing {
    open: Option<OpenDay>,
    last: Option<Repeated>,
}

pub struct KeptLog {
    directory: PathBuf,
    root: String,
    writing: Mutex<Writing>,
}

impl KeptLog {
    pub(crate) fn create(directory: PathBuf) -> Self {
        let root = directory
            .parent()
            .map_or_default(|parent| parent.display().to_string());
        Self {
            directory,
            root,
            writing: Mutex::default(),
        }
    }

    pub fn start(directory: PathBuf) -> Result<Arc<Self>, BoxedError> {
        let kept = Arc::new(Self::create(directory));
        log::set_boxed_logger(Box::new(Arc::clone(&kept)))?;
        log::set_max_level(LevelFilter::Info);
        let previous = take_hook();
        set_hook(Box::new(move |panic| {
            log::error!("{panic}");
            previous(panic);
        }));
        Ok(kept)
    }

    fn lock(&self) -> MutexGuard<'_, Writing> {
        self.writing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn write(&self, line: &Line<'_>) {
        let said = self.in_one_line(&format!("{} {}: {}", line.level, line.source, line.text));
        let mut writing = self.lock();
        let mut written = String::new();
        if let Some(last) = writing.last.as_mut() {
            if last.line == said && last.at.elapsed() < REPEAT_SPAN {
                last.times += 1;
                return;
            }
            if last.times > 0 {
                written = format!(
                    "{} the line above came {} times more\n",
                    stamp(line.at),
                    last.times
                );
            }
        }
        written.push_str(&stamp(line.at));
        written.push(' ');
        written.push_str(&said);
        written.push('\n');
        writing.last = Some(Repeated {
            line: said,
            at: Instant::now(),
            times: 0,
        });
        let _ = io::stderr().write_all(written.as_bytes());
        if self.append(&mut writing, &written).is_err() {
            writing.open = None;
        }
    }

    fn in_one_line(&self, text: &str) -> String {
        let hidden = if self.root.is_empty() {
            text.to_owned()
        } else {
            text.replace(&self.root, HIDDEN_ROOT)
        };
        hidden
            .chars()
            .take(LINE_LENGTH)
            .map(|letter| if letter.is_control() { ' ' } else { letter })
            .collect()
    }

    fn append(&self, writing: &mut Writing, written: &str) -> io::Result<()> {
        let today = OffsetDateTime::now_utc().date();
        let full = writing
            .open
            .as_ref()
            .is_some_and(|open| open.size >= HALF_DAY_BYTES);
        if full {
            writing.open = None;
            rename(self.path_of(today, ""), self.path_of(today, EARLIER))?;
        }
        if writing.open.as_ref().is_none_or(|open| open.day != today) {
            writing.open = Some(self.open_day(today)?);
        }
        if let Some(open) = writing.open.as_mut() {
            open.file.write_all(written.as_bytes())?;
            open.size += u64::try_from(written.len()).unwrap_or(u64::MAX);
        }
        Ok(())
    }

    fn open_day(&self, day: Date) -> io::Result<OpenDay> {
        create_dir_all(&self.directory)?;
        self.sweep()?;
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.path_of(day, ""))?;
        let size = file.metadata()?.len();
        Ok(OpenDay { day, file, size })
    }

    fn path_of(&self, day: Date, half: &str) -> PathBuf {
        let name = day.format(DAY).unwrap_or_default();
        self.directory
            .join(format!("{NAME_PREFIX}{name}{half}.{EXTENSION}"))
    }

    fn sweep(&self) -> io::Result<()> {
        for (path, modified) in self.files()? {
            if modified.elapsed().is_ok_and(|age| age > KEPT_AGE) {
                let _ = remove_file(path);
            }
        }
        Ok(())
    }

    fn files(&self) -> io::Result<Vec<(PathBuf, SystemTime)>> {
        let mut files = Vec::new();
        for entry in read_dir(&self.directory)? {
            files.extend(read_log_file(&entry?));
        }
        files.sort_by_key(|(_, modified)| *modified);
        Ok(files)
    }

    pub(crate) fn read(&self) -> io::Result<Vec<u8>> {
        let _held = self.lock();
        let mut content = Vec::new();
        for (path, _) in self.files()? {
            if is_ours(&path) {
                content.extend(read(path)?);
            }
        }
        Ok(content)
    }
}

impl Log for KeptLog {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        let ours = OUR_TARGETS
            .iter()
            .any(|target| metadata.target().starts_with(target));
        metadata.level() <= if ours { Level::Info } else { Level::Warn }
    }

    fn log(&self, record: &Record<'_>) {
        if self.enabled(record.metadata()) {
            self.write(&Line {
                at: OffsetDateTime::now_utc(),
                level: record.level(),
                source: record.target(),
                text: &record.args().to_string(),
            });
        }
    }

    fn flush(&self) {}
}

fn stamp(at: OffsetDateTime) -> String {
    at.format(TIME).unwrap_or_default()
}

fn read_log_file(entry: &DirEntry) -> Option<(PathBuf, SystemTime)> {
    let path = entry.path();
    if path.extension()? != EXTENSION {
        return None;
    }
    let modified = entry.metadata().ok()?.modified().ok()?;
    Some((path, modified))
}

fn is_ours(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(NAME_PREFIX))
}
