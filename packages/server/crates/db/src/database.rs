use std::{
    fs::{create_dir_all, remove_file},
    path::Path,
    time::Duration,
};

use rusqlite::{Connection, Error, OpenFlags, Result};

use crate::failure::BoxedError;

const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

pub struct OpenOptions {
    pub foreign_keys: bool,
}

pub fn open_database(
    database_path: &Path,
    options: &OpenOptions,
) -> Result<Connection, BoxedError> {
    if let Some(directory) = database_path.parent() {
        create_dir_all(directory)?;
    }
    let connection = Connection::open(database_path)?;
    connection.busy_timeout(BUSY_TIMEOUT)?;
    connection.pragma_update(None, "foreign_keys", options.foreign_keys)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    Ok(connection)
}

pub(crate) fn remove_database(
    connection: Connection,
    database_path: &Path,
) -> Result<(), BoxedError> {
    let journal: String =
        connection.pragma_update_and_check(None, "journal_mode", "DELETE", |row| row.get(0))?;
    if journal != "delete" {
        return Err(format!("the database still keeps its journal as {journal}").into());
    }
    connection.close().map_err(|(_, error)| error)?;
    remove_file(database_path)?;
    Ok(())
}

pub fn open_readonly(database_path: &Path) -> Result<Connection> {
    Connection::open_with_flags(database_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
}

pub fn read_schema_version(connection: &Connection) -> Result<usize> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    usize::try_from(version).map_err(|_| Error::IntegralValueOutOfRange(0, version))
}

pub(crate) fn has_schema(connection: &Connection) -> Result<bool> {
    connection.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_schema)", [], |row| {
        row.get(0)
    })
}

pub(crate) fn write_schema_version(connection: &Connection, version: usize) -> Result<()> {
    connection.execute_batch(&format!("PRAGMA user_version = {version}"))
}
