use musetric_db::BoxedError;

pub(crate) const HEADER_BYTE_LENGTH: usize = 12;
const MAX_BYTE_LENGTH: usize = 1024 * 1024;
const SAMPLE_BYTE_LENGTH: usize = 4;
pub(crate) const MAX_FRAMES: usize = MAX_BYTE_LENGTH / SAMPLE_BYTE_LENGTH;

#[derive(Clone)]
pub(crate) struct StreamPacket {
    pub(crate) start_frame: u32,
    pub(crate) offset: u32,
    pub(crate) samples: Vec<f32>,
}

pub(crate) fn parse(packet: &[u8]) -> Result<StreamPacket, BoxedError> {
    let Some(header) = packet.get(..HEADER_BYTE_LENGTH) else {
        return Err("Recording packet is missing a header".into());
    };
    let start_frame = read_u32(header, 0);
    let offset = read_u32(header, 4);
    let frame_count = read_u32(header, 8) as usize;
    let byte_length = frame_count * SAMPLE_BYTE_LENGTH;
    if byte_length > MAX_BYTE_LENGTH {
        return Err(format!("Recording packet is too large: {byte_length}").into());
    }
    if packet.len() != HEADER_BYTE_LENGTH + byte_length {
        return Err("Recording packet has invalid byte length".into());
    }
    let samples = packet[HEADER_BYTE_LENGTH..]
        .as_chunks::<SAMPLE_BYTE_LENGTH>()
        .0
        .iter()
        .map(|value| f32::from_le_bytes(*value))
        .collect();
    Ok(StreamPacket {
        start_frame,
        offset,
        samples,
    })
}

#[cfg(test)]
pub(crate) fn create_chunk(
    start_frame: u32,
    offset: u32,
    samples: &[f32],
) -> Result<Vec<u8>, BoxedError> {
    let mut packet = create_header(start_frame, offset, samples.len())?;
    append_samples(&mut packet, samples);
    Ok(packet)
}

pub(crate) fn live(take_id: &str, chunk: &StreamPacket) -> Result<Vec<u8>, BoxedError> {
    let mut packet = create_header(chunk.start_frame, chunk.offset, chunk.samples.len())?;
    packet.extend_from_slice(&u32::try_from(take_id.len())?.to_le_bytes());
    packet.extend_from_slice(take_id.as_bytes());
    packet.resize(packet.len().next_multiple_of(SAMPLE_BYTE_LENGTH), 0);
    append_samples(&mut packet, &chunk.samples);
    Ok(packet)
}

fn create_header(start_frame: u32, offset: u32, frame_count: usize) -> Result<Vec<u8>, BoxedError> {
    let mut header = Vec::with_capacity(HEADER_BYTE_LENGTH);
    header.extend_from_slice(&start_frame.to_le_bytes());
    header.extend_from_slice(&offset.to_le_bytes());
    header.extend_from_slice(&u32::try_from(frame_count)?.to_le_bytes());
    Ok(header)
}

fn append_samples(packet: &mut Vec<u8>, samples: &[f32]) {
    packet.reserve(samples.len() * SAMPLE_BYTE_LENGTH);
    for sample in samples {
        packet.extend_from_slice(&sample.to_le_bytes());
    }
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    let mut value = [0_u8; 4];
    value.copy_from_slice(&bytes[offset..offset + 4]);
    u32::from_le_bytes(value)
}
