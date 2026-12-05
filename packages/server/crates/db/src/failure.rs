use std::{
    error::Error,
    fmt::{Display, Formatter, Result as FmtResult},
    io,
    path::{Path, PathBuf},
};

pub type BoxedError = Box<dyn Error + Send + Sync>;

#[must_use]
pub fn is_disk_full(error: &(dyn Error + 'static)) -> bool {
    let file = error.downcast_ref::<io::Error>().is_some_and(|failure| {
        matches!(
            failure.kind(),
            io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded
        )
    });
    let database = error
        .downcast_ref::<rusqlite::Error>()
        .and_then(rusqlite::Error::sqlite_error_code)
        .is_some_and(|code| code == rusqlite::ErrorCode::DiskFull);
    file || database || error.source().is_some_and(is_disk_full)
}

#[derive(Debug)]
pub struct MigrationFailure {
    message: String,
    committed_version: Option<usize>,
    backup_path: Option<PathBuf>,
    cause: Option<BoxedError>,
}

impl MigrationFailure {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            committed_version: None,
            backup_path: None,
            cause: None,
        }
    }

    #[must_use]
    pub fn caused_by(mut self, cause: impl Into<BoxedError>) -> Self {
        self.cause = Some(cause.into());
        self
    }

    #[must_use]
    pub fn committed(mut self, version: usize) -> Self {
        self.committed_version = Some(version);
        self
    }

    #[must_use]
    pub fn backed_up(mut self, path: Option<&Path>) -> Self {
        self.backup_path = path.map(Path::to_path_buf);
        self
    }

    #[must_use]
    pub fn committed_version(&self) -> Option<usize> {
        self.committed_version
    }

    #[must_use]
    pub fn backup_path(&self) -> Option<&Path> {
        self.backup_path.as_deref()
    }
}

impl Display for MigrationFailure {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> FmtResult {
        match &self.cause {
            Some(cause) => write!(formatter, "{}: {cause}", self.message),
            None => formatter.write_str(&self.message),
        }
    }
}

impl Error for MigrationFailure {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        self.cause
            .as_ref()
            .map(|cause| cause.as_ref() as &dyn Error)
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use rusqlite::Connection;

    use super::{BoxedError, is_disk_full};

    #[test]
    fn tells_a_full_disk_from_any_other_failure() {
        let database = Connection::open_in_memory().expect("the database should open");
        database
            .execute_batch("PRAGMA max_page_count = 2; CREATE TABLE Item (body BLOB);")
            .expect("the table should fit");
        let full: BoxedError = database
            .execute("INSERT INTO Item VALUES (zeroblob(100000))", [])
            .expect_err("the database should have no room")
            .into();
        let missing: BoxedError = database
            .execute("INSERT INTO Missing VALUES (1)", [])
            .expect_err("the table should be missing")
            .into();
        let file = |kind: io::ErrorKind| -> BoxedError { io::Error::from(kind).into() };

        assert!(is_disk_full(full.as_ref()));
        assert!(is_disk_full(file(io::ErrorKind::StorageFull).as_ref()));
        assert!(is_disk_full(file(io::ErrorKind::QuotaExceeded).as_ref()));
        assert!(!is_disk_full(missing.as_ref()));
        assert!(!is_disk_full(
            file(io::ErrorKind::PermissionDenied).as_ref()
        ));
    }
}
