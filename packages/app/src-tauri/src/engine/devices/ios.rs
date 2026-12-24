use musetric_native_engine::apple::session_ports::{self, PortsWatch, SessionPort};

use super::{Changed, Devices, Port, SourceKind};

pub(super) type Watch = PortsWatch;

fn input(port: SessionPort) -> Port {
    Port {
        id: port.id,
        label: port.label,
        source_kind: Some(SourceKind::from(port.kind)),
        output_kind: None,
    }
}

fn output(port: SessionPort) -> Port {
    let kind = port.output_kind;
    Port {
        output_kind: Some(kind.into()),
        ..input(port)
    }
}

pub(super) fn list() -> Result<Devices, String> {
    let found = session_ports::list().map_err(|error| error.to_string())?;
    Ok(Devices {
        inputs: found.inputs.into_iter().map(input).collect(),
        default_input: found.current_input,
        outputs: found.outputs.into_iter().map(output).collect(),
        default_output: None,
    })
}

pub(super) fn watch(on_change: Changed) -> Watch {
    session_ports::watch(on_change)
}
