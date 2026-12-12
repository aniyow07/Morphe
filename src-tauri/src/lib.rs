pub mod blame;
pub mod git;
pub mod history;
pub mod session;
pub mod store;
pub mod terminal;
pub mod watch;

use session::{Session, Snapshot};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use store::{Recent, Store};
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    session: Arc<Mutex<Option<Session>>>,
    watcher: Mutex<Option<watch::Watcher>>,
    store: Store,
    launch_path: Option<String>,
    /// Running shells by id (the terminal panel's tabs and splits).
    terms: Arc<Mutex<HashMap<u32, terminal::Term>>>,
    next_term: std::sync::atomic::AtomicU32,
    blame: Arc<blame::Cache>,
}

type CmdResult<T> = Result<T, String>;

// Commands that scan or wait on the session lock run off the main thread (`async`), so a
// slow first scan of a large repository, or a rescan holding the lock, never freezes the window.
#[tauri::command(async)]
fn open_repo(app: AppHandle, state: State<AppState>, path: String) -> CmdResult<Snapshot> {
    // Drop the old watcher first so its thread can't emit for the previous repo.
    state.watcher.lock().unwrap().take();
    close_terms(&state);
    state.blame.clear();
    let session = Session::open(&PathBuf::from(&path))?;
    let root = session.root.to_string_lossy().into_owned();
    state.store.touch_recent(&root, &session.name);
    let mut snapshot = session.snapshot(Default::default());
    let live: Vec<&str> = snapshot.files.iter().map(|f| f.path.as_str()).collect();
    snapshot.viewed = state.store.prune_viewed(&root, &live);
    let (watch_root, git_dir) = (session.root.clone(), session.git_dir.clone());
    *state.session.lock().unwrap() = Some(session);

    let shared = state.session.clone();
    let watcher = watch::start(watch_root, git_dir, move |batch| on_batch(&app, &shared, batch))
        .map_err(|e| format!("Could not watch the repository: {e}"))?;
    *state.watcher.lock().unwrap() = Some(watcher);
    Ok(snapshot)
}

fn on_batch(app: &AppHandle, shared: &Mutex<Option<Session>>, batch: watch::Batch) {
    let mut guard = shared.lock().unwrap();
    let Some(session) = guard.as_mut() else { return };
    if batch.gone {
        let _ = app.emit("repo:gone", session.root.to_string_lossy());
        return;
    }
    let refs_moved = batch.git && session.refs_changed();
    let result = if batch.full || (batch.git && session.git_state_changed()) || (refs_moved && session.has_base()) {
        session.full_rescan()
    } else if !batch.paths.is_empty() {
        session.rescan_paths(batch.paths)
    } else {
        Ok(session.unchanged())
    };
    if refs_moved {
        let _ = app.emit("repo:refs", ());
    }
    match result {
        Ok(change) if !change.is_empty() => {
            let _ = app.emit("repo:changed", change);
        }
        Ok(change) => {
            // Branch switch with an identical tree still updates the chip.
            let _ = app.emit("repo:branch", change.branch);
        }
        Err(_) if !session.root.exists() => {
            let _ = app.emit("repo:gone", session.root.to_string_lossy());
        }
        Err(_) => {} // transient (lock races already retried); the next event will catch up
    }
}

#[tauri::command(async)]
fn get_diff(state: State<AppState>, path: String) -> CmdResult<Option<git::FileDiff>> {
    let guard = state.session.lock().unwrap();
    Ok(guard.as_ref().and_then(|s| s.diff(&path)).map(|d| (*d).clone()))
}

/// The blame job for `path` as of the diff's old side (HEAD or the merge base), if any.
fn blame_job(state: &State<AppState>, path: &str) -> CmdResult<Option<Arc<blame::Job>>> {
    let guard = state.session.lock().unwrap();
    let s = guard.as_ref().ok_or("No repository open")?;
    Ok(s.old_side().map(|commit| state.blame.job(&s.root, path, commit)))
}

/// Start blaming `path` in the background, so hovering a line later answers quickly.
#[tauri::command(async)]
fn start_blame(state: State<AppState>, path: String) -> CmdResult<()> {
    blame_job(&state, &path).map(|_| ())
}

/// Who last changed old-side line `line` of `path`, as soon as the running blame reaches it.
/// Waits off the main thread, without holding the session lock.
#[tauri::command]
async fn blame_line(state: State<'_, AppState>, path: String, line: u32) -> CmdResult<Option<blame::BlameCommit>> {
    let Some(job) = blame_job(&state, &path)? else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || job.line(line as usize))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn get_lines(state: State<AppState>, path: String, start: u32, end: u32) -> CmdResult<Vec<String>> {
    let root = root_of(&state)?;
    git::read_lines(&root, &path, start, end).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn get_file_text(state: State<AppState>, path: String) -> CmdResult<Option<String>> {
    let guard = state.session.lock().unwrap();
    let session = guard.as_ref().ok_or("No repository open")?;
    let repo = session.repo().map_err(|e| e.message().to_string())?;
    git::file_text(&repo, &path).map_err(|e| e.message().to_string())
}

/// The old side of a diff as text, so syntax colouring sees the whole file and not one hunk:
/// the parent of `commit` in History, else HEAD or the merge base. `path` is the old path
/// (before a rename).
#[tauri::command(async)]
fn get_old_text(state: State<AppState>, path: String, commit: Option<String>) -> CmdResult<Option<String>> {
    with_session(&state, |s| {
        let repo = s.repo()?;
        let old = match commit {
            Some(id) => repo.find_commit(git2::Oid::from_str(&id)?)?.parent_ids().next(),
            None => s.old_side(),
        };
        match old {
            Some(old) => git::text_at(&repo, old, &path),
            None => Ok(None),
        }
    })
}

#[tauri::command(async)]
fn list_dir(state: State<AppState>, path: String, show_ignored: bool) -> CmdResult<Vec<git::DirEntry>> {
    with_session(&state, |s| git::list_dir(&s.repo()?, &path, show_ignored))
}

#[tauri::command(async)]
fn list_branches(state: State<AppState>) -> CmdResult<Vec<history::Branch>> {
    with_session(&state, |s| history::branches(&s.repo()?))
}

#[tauri::command(async)]
fn list_commits(
    state: State<AppState>,
    branch: Option<String>,
    skip: usize,
    limit: usize,
) -> CmdResult<Vec<history::CommitInfo>> {
    with_session(&state, |s| s.commits(branch.as_deref(), skip, limit.min(500)))
}

#[tauri::command(async)]
fn open_commit(state: State<AppState>, id: String) -> CmdResult<history::CommitChanges> {
    with_session(&state, |s| Ok(s.commit(&id)?.0.changes.clone()))
}

#[tauri::command(async)]
fn get_commit_diff(state: State<AppState>, id: String, path: String) -> CmdResult<Option<git::FileDiff>> {
    with_session(&state, |s| {
        let (c, repo) = s.commit(&id)?;
        Ok(c.diff(&repo, &path)?.map(|d| (*d).clone()))
    })
}

#[tauri::command(async)]
fn get_commit_lines(state: State<AppState>, id: String, path: String, start: u32, end: u32) -> CmdResult<Vec<String>> {
    with_session(&state, |s| {
        let (c, repo) = s.commit(&id)?;
        c.lines(&repo, &path, start, end)
    })
}

#[tauri::command(async)]
fn get_commit_file_text(state: State<AppState>, id: String, path: String) -> CmdResult<Option<String>> {
    with_session(&state, |s| {
        let (c, repo) = s.commit(&id)?;
        c.text(&repo, &path)
    })
}

#[tauri::command(async)]
fn list_commit_dir(state: State<AppState>, id: String, path: String) -> CmdResult<Vec<git::DirEntry>> {
    with_session(&state, |s| history::list_tree_dir(&s.repo()?, &id, &path))
}

#[tauri::command(async)]
fn set_scan_options(state: State<AppState>, ignore_whitespace: bool, base: Option<String>) -> CmdResult<Snapshot> {
    let mut guard = state.session.lock().unwrap();
    let session = guard.as_mut().ok_or("No repository open")?;
    session.set_scan_options(ignore_whitespace, base).map_err(|e| e.message().to_string())?;
    let root = session.root.to_string_lossy().into_owned();
    let mut snapshot = session.snapshot(Default::default());
    let live: Vec<&str> = snapshot.files.iter().map(|f| f.path.as_str()).collect();
    snapshot.viewed = state.store.prune_viewed(&root, &live);
    Ok(snapshot)
}

/// Open `path` (relative to the repo) at `line` in an editor. `editor` is a command such as
/// "code"; empty means the OS default app for the file.
#[tauri::command]
fn open_in_editor(state: State<AppState>, path: String, line: Option<u32>, editor: String) -> CmdResult<()> {
    let root = root_of(&state)?;
    if path.split(['/', '\\']).any(|p| p == "..") {
        return Err("Path is outside the repository".into());
    }
    let full = root.join(&path).to_string_lossy().into_owned();
    let ed = editor.trim();
    let mut cmd = if ed.is_empty() {
        system_open(&full)
    } else {
        let mut c = shell_command(ed);
        // VS Code and its forks need -g to take file:line; Zed and Sublime take it as is.
        // Editors that take a folder open the repository as the project (reusing its window
        // when it is already open) and then go to the file inside it.
        if matches!(ed, "code" | "cursor" | "windsurf" | "codium" | "zed" | "subl") {
            c.arg(root.as_os_str());
        }
        if matches!(ed, "code" | "cursor" | "windsurf" | "codium") {
            c.arg("-g");
        }
        c.arg(match line {
            Some(l) => format!("{full}:{l}"),
            None => full.clone(),
        });
        c
    };
    let who = if ed.is_empty() { "the default app" } else { ed };
    cmd.spawn().map(|_| ()).map_err(|e| format!("Could not start {who}: {e}"))
}

/// Editors install as .cmd shims on Windows (code.cmd), which only start through cmd.
fn shell_command(program: &str) -> std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", program]).creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        c
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new(program)
    }
}

fn system_open(path: &str) -> std::process::Command {
    let program = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let mut c = std::process::Command::new(program);
    c.arg(path);
    c
}

fn with_session<T>(state: &State<AppState>, f: impl FnOnce(&mut Session) -> Result<T, git2::Error>) -> CmdResult<T> {
    let mut guard = state.session.lock().unwrap();
    let session = guard.as_mut().ok_or("No repository open")?;
    f(session).map_err(|e| e.message().to_string())
}

#[tauri::command]
fn set_viewed(state: State<AppState>, path: String, hash: Option<String>) -> CmdResult<()> {
    let root = root_of(&state)?;
    state.store.set_viewed(&root.to_string_lossy(), &path, hash.as_deref());
    Ok(())
}

#[tauri::command]
fn set_viewed_many(state: State<AppState>, marks: std::collections::HashMap<String, Option<String>>) -> CmdResult<()> {
    let root = root_of(&state)?;
    state.store.set_viewed_many(&root.to_string_lossy(), marks);
    Ok(())
}

#[tauri::command]
fn recent_repos(state: State<AppState>) -> Vec<Recent> {
    state.store.recents()
}

#[tauri::command]
fn forget_recent(state: State<AppState>, path: String) {
    state.store.forget_recent(&path);
}

#[tauri::command]
fn launch_path(state: State<AppState>) -> Option<String> {
    state.launch_path.clone()
}

#[tauri::command]
fn close_repo(state: State<AppState>) {
    close_terms(&state);
    state.watcher.lock().unwrap().take();
    state.session.lock().unwrap().take();
}

fn root_of(state: &State<AppState>) -> CmdResult<PathBuf> {
    let guard = state.session.lock().unwrap();
    guard.as_ref().map(|s| s.root.clone()).ok_or_else(|| "No repository open".into())
}

#[derive(Clone, serde::Serialize)]
struct TermData {
    id: u32,
    data: String,
}

/// Ends every shell (switching or closing the repository). Dropped outside the lock, since
/// ending one runs its exit handler, which takes the lock too.
fn close_terms(state: &State<AppState>) {
    let all = std::mem::take(&mut *state.terms.lock().unwrap());
    drop(all);
}

/// Starts another shell in the repository folder; returns its id, which tags its
/// `term:data` output and `term:exit`.
#[tauri::command]
fn term_open(app: AppHandle, state: State<AppState>, cols: u16, rows: u16) -> CmdResult<u32> {
    let root = root_of(&state)?;
    let id = state.next_term.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (out, end) = (app.clone(), app.clone());
    let terms = state.terms.clone();
    let t = terminal::Term::spawn(
        id,
        &root,
        cols,
        rows,
        move |data| {
            let _ = out.emit("term:data", TermData { id, data });
        },
        move || {
            let gone = terms.lock().unwrap().remove(&id);
            drop(gone);
            let _ = end.emit("term:exit", id);
        },
    )?;
    state.terms.lock().unwrap().insert(id, t);
    Ok(id)
}

#[tauri::command]
fn term_write(state: State<AppState>, id: u32, data: String) -> CmdResult<()> {
    match state.terms.lock().unwrap().get_mut(&id) {
        Some(t) => t.write(&data),
        None => Ok(()),
    }
}

#[tauri::command]
fn term_resize(state: State<AppState>, id: u32, cols: u16, rows: u16) -> CmdResult<()> {
    match state.terms.lock().unwrap().get(&id) {
        Some(t) => t.resize(cols, rows),
        None => Ok(()),
    }
}

/// Ends one shell (its terminal was closed).
#[tauri::command]
fn term_close(state: State<AppState>, id: u32) {
    let gone = state.terms.lock().unwrap().remove(&id);
    drop(gone);
}

/// `morphe <path>`: the first non-flag argument, resolved against the current directory.
fn cli_path() -> Option<String> {
    let arg = std::env::args().skip(1).find(|a| !a.starts_with('-'))?;
    let p = PathBuf::from(arg);
    let p = if p.is_absolute() { p } else { std::env::current_dir().ok()?.join(p) };
    Some(p.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(AppState {
                session: Arc::new(Mutex::new(None)),
                watcher: Mutex::new(None),
                store: Store::new(dir),
                launch_path: cli_path(),
                terms: Arc::new(Mutex::new(HashMap::new())),
                next_term: std::sync::atomic::AtomicU32::new(1),
                blame: Arc::new(blame::Cache::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_repo,
            get_diff,
            start_blame,
            blame_line,
            get_lines,
            get_file_text,
            get_old_text,
            set_viewed,
            set_viewed_many,
            recent_repos,
            forget_recent,
            launch_path,
            close_repo,
            list_dir,
            list_branches,
            list_commits,
            open_commit,
            get_commit_diff,
            get_commit_lines,
            get_commit_file_text,
            set_scan_options,
            open_in_editor,
            list_commit_dir,
            term_open,
            term_write,
            term_resize,
            term_close
        ])
        .run(tauri::generate_context!())
        .expect("error while running Morphe");
}
