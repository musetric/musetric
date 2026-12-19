use musetric_native_engine::apple::session_ports::{self, PortsWatch, SessionPort};

use super::{Changed, Devices, Port, SourceKind};

pub(super) type Watch = PortsWatch;

fn listed(found: Vec<SessionPort>) -> Vec<Port> {
    found
        .into_iter()
        .map(|port| Port {
            id: port.id,
            label: port.label,
            source_kind: Some(SourceKind::from(port.kind)),
        })
        .collect()
}

pub(super) fn list() -> Result<Devices, String> {
    let found = session_ports::list().map_err(|error| error.to_string())?;
    Ok(Devices {
        inputs: listed(found.inputs),
        default_input: found.current_input,
        outputs: listed(found.outputs),
        default_output: None,
    })
}

pub(super) fn watch(on_change: Changed) -> Watch {
    session_ports::watch(on_change)
}
