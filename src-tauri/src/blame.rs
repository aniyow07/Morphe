//! Line blame for one file as of one commit (the diff's old side: HEAD or the merge base).
//!
//! A blame runs as a background job that streams `git blame --incremental`, so a line can be
//! answered as soon as git reaches it: on pandas' 20k-line frame.py half the lines are known
//! after ~1.6 s of a ~8 s blame. Falls back to libgit2 (slower, all at once) when no git is on
//! the PATH. Jobs are kept per (file, commit); a commit never changes, so a job only goes
//! stale when the old side moves to another commit, which is a different key.

use git2::{BlameOptions, Oid, Repository};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    pub id: String,
    pub author: String,
    /// Author time, seconds since the epoch.
    pub time: i64,
    pub summary: String,
}

/// Blame known so far: `lines[i]` indexes `commits` for line i + 1, or -1 while unknown.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Blame {
    pub commits: Vec<BlameCommit>,
    pub lines: Vec<i32>,
}

impl Blame {
    fn set(&mut self, start: usize, count: usize, commit: usize) {
        if start == 0 || count == 0 {
            return;
        }
        if self.lines.len() < start - 1 + count {
            self.lines.resize(start - 1 + count, -1);
        }
        self.lines[start - 1..start - 1 + count].fill(commit as i32);
    }

    fn line(&self, line: usize) -> Option<&BlameCommit> {
        let i = *self.lines.get(line.checked_sub(1)?)?;
        self.commits.get(usize::try_from(i).ok()?)
    }
}

/// Parses `git blame --incremental` a line at a time. Each group is "<sha> <orig> <final>
/// <count>", then the commit's headers the first time it appears, ending with "filename".
#[derive(Default)]
pub struct Parser {
    index: HashMap<String, usize>,
    group: Option<(usize, usize, usize)>,
}

impl Parser {
    /// Feed one output line; true when it finished a group (new lines are known).
    pub fn feed(&mut self, b: &mut Blame, line: &str) -> bool {
        let (key, rest) = line.split_once(' ').unwrap_or((line, ""));
        if key.len() == 40 && key.bytes().all(|c| c.is_ascii_hexdigit()) {
            let i = *self.index.entry(key.to_string()).or_insert_with(|| {
                b.commits.push(BlameCommit { id: key.to_string(), author: String::new(), time: 0, summary: String::new() });
                b.commits.len() - 1
            });
            let mut nums = rest.split(' ').skip(1).map(|n| n.parse::<usize>().unwrap_or(0));
            self.group = Some((i, nums.next().unwrap_or(0), nums.next().unwrap_or(0)));
            return false;
        }
        let Some((i, start, count)) = self.group else { return false };
        let c = &mut b.commits[i];
        match key {
            "author" => c.author = rest.to_string(),
            "author-time" => c.time = rest.parse().unwrap_or(0),
            "summary" => c.summary = rest.to_string(),
            "filename" => {
                b.set(start, count, i);
                self.group = None;
                return true;
            }
            _ => {}
        }
        false
    }
}

pub fn parse_incremental(out: &str) -> Blame {
    let mut b = Blame::default();
    let mut p = Parser::default();
    for line in out.lines() {
        p.feed(&mut b, line);
    }
    b
}

#[derive(Default)]
struct Progress {
    blame: Blame,
    done: bool,
    error: Option<String>,
}

/// One file's blame, filling in on a background thread.
pub struct Job {
    state: Mutex<Progress>,
    ready: Condvar,
}

impl Job {
    pub fn start(root: PathBuf, path: String, commit: Oid) -> Arc<Job> {
        let job = Arc::new(Job { state: Mutex::new(Progress::default()), ready: Condvar::new() });
        let j = job.clone();
        std::thread::spawn(move || {
            let result = j.run(&root, &path, commit);
            let mut s = j.state.lock().unwrap();
            s.done = true;
            s.error = result.err();
            j.ready.notify_all();
        });
        job
    }

    /// Who last changed `line`, waiting until the blame reaches it. None when the line has
    /// no blame (beyond the end of the file, or the file isn't in that commit).
    pub fn line(&self, line: usize) -> Result<Option<BlameCommit>, String> {
        let mut s = self.state.lock().unwrap();
        loop {
            if let Some(c) = s.blame.line(line) {
                return Ok(Some(c.clone()));
            }
            if s.done {
                return s.error.clone().map_or(Ok(None), Err);
            }
            s = self.ready.wait(s).unwrap();
        }
    }

    pub fn wait(&self) -> Result<Blame, String> {
        let mut s = self.state.lock().unwrap();
        while !s.done {
            s = self.ready.wait(s).unwrap();
        }
        s.error.clone().map_or(Ok(s.blame.clone()), Err)
    }

    fn run(&self, root: &Path, path: &str, commit: Oid) -> Result<(), String> {
        let repo = Repository::open(root).map_err(|e| e.message().to_string())?;
        // An added file, or one that isn't text: nothing to blame on the old side.
        let tree = repo.find_commit(commit).and_then(|c| c.tree()).map_err(|e| e.message().to_string())?;
        if tree.get_path(Path::new(path)).is_err() {
            return Ok(());
        }
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(root).args(["blame", "--incremental"]).arg(commit.to_string()).arg("--").arg(path);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let Ok(mut child) = cmd.spawn() else {
            let b = blame_libgit2(&repo, path, commit)?;
            self.state.lock().unwrap().blame = b;
            return Ok(());
        };
        let mut parser = Parser::default();
        for line in BufReader::new(child.stdout.take().unwrap()).lines() {
            let Ok(line) = line else { break };
            let mut s = self.state.lock().unwrap();
            if parser.feed(&mut s.blame, &line) {
                self.ready.notify_all();
            }
        }
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        match child.wait() {
            Ok(st) if st.success() => Ok(()),
            _ => Err(err.trim().lines().next().unwrap_or("git blame failed").to_string()),
        }
    }
}

fn blame_libgit2(repo: &Repository, path: &str, commit: Oid) -> Result<Blame, String> {
    let mut opts = BlameOptions::new();
    opts.newest_commit(commit);
    let blame = repo.blame_file(Path::new(path), Some(&mut opts)).map_err(|e| e.message().to_string())?;
    let mut b = Blame::default();
    let mut index: HashMap<Oid, usize> = HashMap::new();
    for h in blame.iter() {
        let id = h.final_commit_id();
        let i = *index.entry(id).or_insert_with(|| {
            let sig = h.final_signature();
            let summary = repo.find_commit(id).ok().and_then(|c| c.summary().ok().flatten().map(str::to_string)).unwrap_or_default();
            b.commits.push(BlameCommit {
                id: id.to_string(),
                author: sig.as_ref().and_then(|s| s.name().ok()).unwrap_or("").to_string(),
                time: sig.map(|s| s.when().seconds()).unwrap_or(0),
                summary,
            });
            b.commits.len() - 1
        });
        b.set(h.final_start_line(), h.lines_in_hunk(), i);
    }
    Ok(b)
}

/// Recent blame jobs, keyed by path and commit.
pub struct Cache {
    jobs: Mutex<VecDeque<((String, Oid), Arc<Job>)>>,
}

const CACHE_SIZE: usize = 24;

impl Cache {
    pub fn new() -> Self {
        Cache { jobs: Mutex::new(VecDeque::new()) }
    }

    /// The job for `path` at `commit`, started if there is none yet.
    pub fn job(&self, root: &Path, path: &str, commit: Oid) -> Arc<Job> {
        let mut jobs = self.jobs.lock().unwrap();
        if let Some(i) = jobs.iter().position(|((p, c), _)| p == path && *c == commit) {
            let hit = jobs.remove(i).unwrap();
            let job = hit.1.clone();
            jobs.push_front(hit);
            return job;
        }
        let job = Job::start(root.to_path_buf(), path.to_string(), commit);
        jobs.push_front(((path.to_string(), commit), job.clone()));
        jobs.truncate(CACHE_SIZE);
        job
    }

    pub fn clear(&self) {
        self.jobs.lock().unwrap().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_incremental_groups() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let out = format!(
            "{a} 1 1 2\nauthor Ann\nauthor-time 100\nsummary First\nfilename f.txt\n\
             {b} 3 3 1\nauthor Bo\nauthor-time 200\nsummary Second\nprevious {a} f.txt\nfilename f.txt\n\
             {a} 4 4 1\nfilename f.txt\n"
        );
        let r = parse_incremental(&out);
        assert_eq!(r.lines, vec![0, 0, 1, 0]);
        assert_eq!(r.commits[0].author, "Ann");
        assert_eq!(r.commits[1].summary, "Second");
        assert_eq!(r.commits[1].time, 200);
    }

    #[test]
    fn a_line_is_only_known_once_its_group_ends() {
        let a = "a".repeat(40);
        let mut b = Blame::default();
        let mut p = Parser::default();
        assert!(!p.feed(&mut b, &format!("{a} 1 1 1")));
        assert!(!p.feed(&mut b, "author Ann"));
        assert!(b.line(1).is_none());
        assert!(p.feed(&mut b, "filename f.txt"));
        assert_eq!(b.line(1).unwrap().author, "Ann");
    }

    #[test]
    fn blames_a_real_repo() {
        let dir = tempfile::TempDir::new().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        std::fs::write(dir.path().join("f.txt"), "one\ntwo\n").unwrap();
        let mut idx = repo.index().unwrap();
        idx.add_path(Path::new("f.txt")).unwrap();
        idx.write().unwrap();
        let tree = repo.find_tree(idx.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::new("Ann", "ann@example.com", &git2::Time::new(1_000, 0)).unwrap();
        let id = repo.commit(Some("HEAD"), &sig, &sig, "Add f", &tree, &[]).unwrap();
        let want = BlameCommit { id: id.to_string(), author: "Ann".into(), time: 1_000, summary: "Add f".into() };

        let lib = blame_libgit2(&repo, "f.txt", id).unwrap();
        assert_eq!(lib.lines, vec![0, 0]);
        assert_eq!(lib.commits[0], want);

        let cache = Cache::new();
        let job = cache.job(dir.path(), "f.txt", id);
        assert_eq!(job.line(2).unwrap(), Some(want));
        assert_eq!(job.line(3).unwrap(), None);
        assert_eq!(job.wait().unwrap().lines, lib.lines);
        assert!(Arc::ptr_eq(&job, &cache.job(dir.path(), "f.txt", id)));
        assert_eq!(cache.job(dir.path(), "missing.txt", id).line(1).unwrap(), None);
    }
}
