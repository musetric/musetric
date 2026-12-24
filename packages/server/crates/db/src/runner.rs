use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::{
    backup::create_backup,
    database::{
        OpenOptions, has_schema, open_database, open_readonly, read_schema_version,
        remove_database, write_schema_version,
    },
    failure::{BoxedError, MigrationFailure},
    schema::{FIRST_VERSION, MIGRATIONS, Migration},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    pub from_version: usize,
    pub to_version: usize,
    pub backup_path: Option<PathBuf>,
}

struct Held {
    version: usize,
    is_earlier: bool,
}

fn read_held(connection: &Connection) -> rusqlite::Result<Held> {
    let version = read_schema_version(connection)?;
    let is_earlier = version < FIRST_VERSION && has_schema(connection)?;
    Ok(Held {
        version,
        is_earlier,
    })
}

fn probe(database_path: &Path) -> Result<Held, MigrationFailure> {
    if !database_path.exists() {
        return Ok(Held {
            version: 0,
            is_earlier: false,
        });
    }
    open_readonly(database_path)
        .and_then(|connection| read_held(&connection))
        .map_err(|cause| {
            MigrationFailure::new("The database file could not be read and may be damaged.")
                .caused_by(cause)
        })
}

fn open_for_migration(database_path: &Path) -> Result<Connection, MigrationFailure> {
    let options = OpenOptions {
        foreign_keys: false,
    };
    open_database(database_path, &options).map_err(|cause| {
        MigrationFailure::new("The database could not be opened for migration.").caused_by(cause)
    })
}

fn take_backup(
    connection: &Connection,
    database_path: &Path,
    version: usize,
) -> Result<PathBuf, MigrationFailure> {
    create_backup(connection, database_path, version).map_err(|cause| {
        MigrationFailure::new("The database backup could not be created, so nothing was changed.")
            .caused_by(cause)
    })
}

fn set_aside(database_path: &Path, version: usize) -> Result<PathBuf, MigrationFailure> {
    let connection = open_for_migration(database_path)?;
    let backup_path = take_backup(&connection, database_path, version)?;
    remove_database(connection, database_path).map_err(|cause| {
        MigrationFailure::new(
            "The database of an earlier version was copied but could not be replaced by a new one.",
        )
        .backed_up(Some(&backup_path))
        .caused_by(cause)
    })?;
    Ok(backup_path)
}

fn run_statements(
    connection: &Connection,
    statements: Migration,
    version: usize,
) -> Result<(), BoxedError> {
    connection.execute_batch("BEGIN IMMEDIATE")?;
    for statement in statements {
        connection.execute_batch(statement)?;
    }
    let mut violations = connection.prepare("PRAGMA foreign_key_check")?;
    if violations.query([])?.next()?.is_some() {
        return Err("the migration left a dangling foreign key".into());
    }
    drop(violations);
    write_schema_version(connection, version)?;
    connection.execute_batch("COMMIT")?;
    Ok(())
}

fn apply_migration(
    connection: &Connection,
    statements: Migration,
    (previous, version): (usize, usize),
    backup_path: Option<&Path>,
) -> Result<(), MigrationFailure> {
    run_statements(connection, statements, version).map_err(|cause| {
        let _ = connection.execute_batch("ROLLBACK");
        MigrationFailure::new(format!(
            "Migration v{version} did not finish. It was rolled back, so the database still holds schema v{previous}."
        ))
        .committed(previous)
        .backed_up(backup_path)
        .caused_by(cause)
    })
}

pub fn run_migrations(
    database_path: &Path,
    steps: &[Migration],
) -> Result<MigrationReport, MigrationFailure> {
    let latest = FIRST_VERSION - 1 + steps.len();
    let Held {
        version: from_version,
        is_earlier,
    } = probe(database_path)?;
    if from_version > latest {
        return Err(MigrationFailure::new(format!(
            "The database holds schema v{from_version}, which this build does not know: it supports v{latest}. Install the newer version again, or restore an older copy of the database."
        )));
    }
    if from_version == latest {
        return Ok(MigrationReport {
            from_version,
            to_version: latest,
            backup_path: None,
        });
    }

    let copy_of_earlier = is_earlier
        .then(|| set_aside(database_path, from_version))
        .transpose()?;
    let connection = open_for_migration(database_path)?;
    let mut held = if is_earlier { 0 } else { from_version };
    let backup_path = if held > 0 {
        Some(take_backup(&connection, database_path, held)?)
    } else {
        copy_of_earlier
    };
    for version in FIRST_VERSION.max(held + 1)..=latest {
        apply_migration(
            &connection,
            steps[version - FIRST_VERSION],
            (held, version),
            backup_path.as_deref(),
        )?;
        held = version;
    }
    Ok(MigrationReport {
        from_version,
        to_version: latest,
        backup_path,
    })
}

pub fn init_database(database_path: &Path) -> Result<MigrationReport, MigrationFailure> {
    run_migrations(database_path, MIGRATIONS)
}
