use std::path::{Path, PathBuf};

use rusqlite::{Connection, Result};

const REFERENCED_BLOB_IDS: &str = "SELECT blobId FROM AudioMaster
     UNION ALL SELECT waveBlobId AS blobId FROM AudioMaster WHERE waveBlobId IS NOT NULL
     UNION ALL SELECT waveBlobId AS blobId FROM Recording WHERE waveBlobId IS NOT NULL
     UNION ALL SELECT speakerPathBlobId AS blobId FROM Recording WHERE speakerPathBlobId IS NOT NULL
     UNION ALL SELECT blobId FROM RecordingPiece
     UNION ALL SELECT blobId FROM RecordingRun
     UNION ALL SELECT playedBlobId AS blobId FROM RecordingRun
     UNION ALL SELECT cleanedBlobId AS blobId FROM RecordingRun WHERE cleanedBlobId IS NOT NULL
     UNION ALL SELECT voiceBlobId AS blobId FROM RecordingRun WHERE voiceBlobId IS NOT NULL
     UNION ALL SELECT blobId FROM Preview
     UNION ALL SELECT blobId FROM Subtitle
     UNION ALL SELECT blobId FROM Rhythm
     UNION ALL SELECT blobId FROM Key
     UNION ALL SELECT blobId FROM Chords
     UNION ALL SELECT blobId FROM VoiceRange";

#[must_use]
pub fn blob_path(blobs_path: &Path, blob_id: &str) -> PathBuf {
    let level1 = blob_id.get(0..2).unwrap_or(blob_id);
    let level2 = blob_id.get(2..4).unwrap_or_default();
    blobs_path.join(level1).join(level2).join(blob_id)
}

pub(crate) fn read_referenced_blob_ids(connection: &Connection) -> Result<Vec<String>> {
    let mut statement = connection.prepare(REFERENCED_BLOB_IDS)?;
    let rows = statement.query_map([], |row| row.get(0))?;
    rows.collect()
}
