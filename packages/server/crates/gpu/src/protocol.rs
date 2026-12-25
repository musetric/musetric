use serde_json::{Value, json};

pub(crate) const JOB_SOCKET_PATH: &str = "/jobs";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExecutorPass {
    Decode,
    Repair,
}

impl ExecutorPass {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "decode" => Some(Self::Decode),
            "repair" => Some(Self::Repair),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ExecutorProgress {
    pub done: u64,
    pub total: u64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ExecutorPhase {
    Loading(Option<ExecutorProgress>),
    Building,
    Loaded,
    Running {
        pass: ExecutorPass,
        unit: u32,
        unit_count: u32,
    },
}

pub(crate) enum ExecutorMessage {
    Alive,
    DeviceLost,
    Log {
        level: log::Level,
        message: String,
    },
    Ready {
        adapter: bool,
        shader_f16: bool,
    },
    Phase(ExecutorPhase),
    Answer {
        job_id: String,
        result: Value,
    },
    Failure {
        job_id: String,
        error: String,
    },
    UnitOpened {
        job_id: String,
        attempt_id: String,
    },
    UnitDone {
        job_id: String,
        attempt_id: String,
        unit: u32,
    },
}

pub(crate) fn read_executor_message(text: &str) -> Option<ExecutorMessage> {
    let message: Value = serde_json::from_str(text).ok()?;
    let kind = message.get("type")?.as_str()?;
    if kind == "pong" {
        return Some(ExecutorMessage::Alive);
    }
    if kind == "deviceLost" {
        return Some(ExecutorMessage::DeviceLost);
    }
    if kind == "ready" {
        return Some(ExecutorMessage::Ready {
            adapter: message.get("adapter")?.as_bool()?,
            shader_f16: message.get("shaderF16")?.as_bool()?,
        });
    }
    if kind == "log" {
        let level = match message.get("level")?.as_str()? {
            "error" => log::Level::Error,
            "warn" => log::Level::Warn,
            _ => return None,
        };
        return Some(ExecutorMessage::Log {
            level,
            message: message.get("message")?.as_str()?.to_owned(),
        });
    }
    let job_id = message.get("jobId")?.as_str()?.to_owned();
    match kind {
        "loading" => Some(ExecutorMessage::Phase(ExecutorPhase::Loading(
            read_progress(&message),
        ))),
        "building" => Some(ExecutorMessage::Phase(ExecutorPhase::Building)),
        "loaded" => Some(ExecutorMessage::Phase(ExecutorPhase::Loaded)),
        "running" => read_running(&message).map(ExecutorMessage::Phase),
        "result" => Some(ExecutorMessage::Answer {
            job_id,
            result: message.get("result").cloned().unwrap_or(Value::Null),
        }),
        "failed" => Some(ExecutorMessage::Failure {
            job_id,
            error: message.get("error")?.as_str()?.to_owned(),
        }),
        "unitOpened" => Some(ExecutorMessage::UnitOpened {
            job_id,
            attempt_id: message.get("attemptId")?.as_str()?.to_owned(),
        }),
        "unitDone" => Some(ExecutorMessage::UnitDone {
            job_id,
            attempt_id: message.get("attemptId")?.as_str()?.to_owned(),
            unit: read_count(&message, "unit")?,
        }),
        _ => None,
    }
}

fn read_running(message: &Value) -> Option<ExecutorPhase> {
    Some(ExecutorPhase::Running {
        pass: ExecutorPass::parse(message.get("pass")?.as_str()?)?,
        unit: read_count(message, "unit")?,
        unit_count: read_count(message, "unitCount")?,
    })
}

fn read_progress(message: &Value) -> Option<ExecutorProgress> {
    Some(ExecutorProgress {
        done: message.get("loaded")?.as_u64()?,
        total: message.get("total")?.as_u64()?,
    })
}

fn read_count(message: &Value, name: &str) -> Option<u32> {
    u32::try_from(message.get(name)?.as_u64()?).ok()
}

pub(crate) fn write_ping_command() -> String {
    json!({ "type": "ping" }).to_string()
}

pub(crate) fn write_reload_command() -> String {
    json!({ "type": "reload" }).to_string()
}

pub(crate) fn write_job_command(job_id: &str, api: &str, request: &Value) -> String {
    json!({
        "type": "job",
        "jobId": job_id,
        "api": api,
        "request": request,
    })
    .to_string()
}

pub(crate) fn write_unit_command(
    job_id: &str,
    attempt_id: &str,
    unit: u32,
    unit_count: u32,
) -> String {
    json!({
        "type": "unit",
        "jobId": job_id,
        "attemptId": attempt_id,
        "unit": unit,
        "unitCount": unit_count,
    })
    .to_string()
}

pub(crate) fn write_unit_close(job_id: &str, attempt_id: &str) -> String {
    json!({
        "type": "unitClose",
        "jobId": job_id,
        "attemptId": attempt_id,
    })
    .to_string()
}
