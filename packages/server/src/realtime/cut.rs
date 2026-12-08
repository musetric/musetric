use std::{collections::VecDeque, path::Path};

use musetric_db::BoxedError;
use tokio::{
    fs::{create_dir_all, read, rename, write},
    sync::Mutex,
};

const CUT_TAKES: &str = "cutTakes.json";
const NEXT_CUT_TAKES: &str = "cutTakes.json.next";
const MEMORY: usize = 64;

#[derive(Default)]
pub(crate) struct CutTakes(Mutex<Option<VecDeque<String>>>);

impl CutTakes {
    pub(crate) async fn remember(&self, work_path: &Path, take_id: &str) {
        let mut known = self.0.lock().await;
        let cut = load(&mut known, work_path).await;
        if cut.len() == MEMORY {
            cut.pop_front();
        }
        cut.push_back(take_id.to_owned());
        let _ = store(work_path, cut).await;
    }

    pub(crate) async fn holds(&self, work_path: &Path, take_id: &str) -> bool {
        let mut known = self.0.lock().await;
        load(&mut known, work_path)
            .await
            .iter()
            .any(|cut| cut == take_id)
    }
}

async fn load<'known>(
    known: &'known mut Option<VecDeque<String>>,
    work_path: &Path,
) -> &'known mut VecDeque<String> {
    if known.is_none() {
        let stored = read(work_path.join(CUT_TAKES))
            .await
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        *known = Some(stored);
    }
    known.get_or_insert_default()
}

async fn store(work_path: &Path, cut: &VecDeque<String>) -> Result<(), BoxedError> {
    create_dir_all(work_path).await?;
    let next = work_path.join(NEXT_CUT_TAKES);
    write(&next, serde_json::to_vec(cut)?).await?;
    rename(&next, work_path.join(CUT_TAKES)).await?;
    Ok(())
}
