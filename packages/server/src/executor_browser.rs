use std::{
    io::{self, Write},
    path::{self, Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};

use musetric_db::BoxedError;
use musetric_gpu::ExecutorHost;
use tokio::{
    process::Command,
    select,
    task::JoinHandle,
    time::{sleep, timeout},
};

const RESTART_DELAY: Duration = Duration::from_secs(3);
const PAGE_LIMIT: Duration = Duration::from_secs(30);
const LONGEST_PAGE_LIMIT: Duration = Duration::from_mins(8);
const PROFILE_DIRECTORY: &str = "executor-browser";
const BROWSER_ARGS: [&str; 10] = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--enable-unsafe-webgpu",
    "--ignore-gpu-blocklist",
    "--force_high_performance_gpu",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-extensions",
];
#[cfg(target_os = "linux")]
const PLATFORM_ARGS: [&str; 1] = ["--enable-features=Vulkan"];
#[cfg(not(target_os = "linux"))]
const PLATFORM_ARGS: [&str; 0] = [];

pub(crate) struct ExecutorBrowserOptions {
    pub(crate) executable: PathBuf,
    pub(crate) work: PathBuf,
    pub(crate) host: Arc<ExecutorHost>,
}

pub(crate) struct ExecutorBrowser {
    supervisor: JoinHandle<()>,
}

impl ExecutorBrowser {
    pub(crate) fn start(options: ExecutorBrowserOptions) -> Result<Self, BoxedError> {
        let profile = path::absolute(options.work.join(PROFILE_DIRECTORY))?;
        let supervisor = tokio::spawn(async move {
            let mut page_limit = PAGE_LIMIT;
            loop {
                let ended = run_browser(&options, &profile, &mut page_limit).await;
                let reason = ended.unwrap_or_else(|error| error.to_string());
                let _ = writeln!(
                    io::stderr().lock(),
                    "The executor browser ended ({reason}); starting it again"
                );
                sleep(RESTART_DELAY).await;
                options.host.forget_lost_devices();
            }
        });
        Ok(Self { supervisor })
    }
}

impl Drop for ExecutorBrowser {
    fn drop(&mut self) {
        self.supervisor.abort();
    }
}

async fn run_browser(
    options: &ExecutorBrowserOptions,
    profile: &Path,
    page_limit: &mut Duration,
) -> Result<String, BoxedError> {
    #[cfg(target_os = "windows")]
    let job = create_job()?;
    let mut child = Command::new(&options.executable)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args(BROWSER_ARGS)
        .args(PLATFORM_ARGS)
        .arg(options.host.base_url())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    #[cfg(target_os = "windows")]
    {
        let handle = child
            .raw_handle()
            .ok_or("the executor browser has no process handle")?;
        job.assign_process(handle as isize)?;
    }
    select! {
        exited = child.wait() => Ok(exited?.to_string()),
        waited = wait_without_page(&options.host, page_limit) => {
            child.kill().await?;
            Ok(format!("no page for {} s", waited.as_secs()))
        }
    }
}

async fn wait_without_page(host: &ExecutorHost, page_limit: &mut Duration) -> Duration {
    while timeout(*page_limit, host.page_connected()).await.is_ok() {
        *page_limit = PAGE_LIMIT;
        host.every_page_gone().await;
    }
    let waited = *page_limit;
    *page_limit = (waited * 2).min(LONGEST_PAGE_LIMIT);
    waited
}

#[cfg(target_os = "windows")]
fn create_job() -> Result<win32job::Job, BoxedError> {
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    Ok(win32job::Job::create_with_limit_info(&info)?)
}

#[must_use]
pub(crate) fn find_browser() -> Option<PathBuf> {
    browser_candidates().into_iter().find(|path| path.is_file())
}

#[cfg(target_os = "windows")]
fn browser_candidates() -> Vec<PathBuf> {
    let roots = ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from);
    roots
        .flat_map(|root| {
            [
                root.join("Google/Chrome/Application/chrome.exe"),
                root.join("Microsoft/Edge/Application/msedge.exe"),
            ]
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn browser_candidates() -> Vec<PathBuf> {
    [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn browser_candidates() -> Vec<PathBuf> {
    let names = [
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "microsoft-edge",
    ];
    std::env::var_os("PATH").map_or_default(|paths| {
        std::env::split_paths(&paths)
            .flat_map(|directory| names.map(|name| directory.join(name)))
            .collect()
    })
}
