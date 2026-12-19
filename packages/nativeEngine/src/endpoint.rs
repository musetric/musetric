#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndpointKind {
    BuiltIn,
    Bluetooth,
    Software,
    Worn,
    Other,
}
