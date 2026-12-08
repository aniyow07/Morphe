//! The built-in terminal: one shell in a pseudo-terminal, started in the repository folder.
//! Output streams to the frontend as text; input and size changes come back as commands.

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::io::{Read, Write};
use std::path::Path;

pub struct Term {
    pub id: u32,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

impl Drop for Term {
    fn drop(&mut self) {
        let _ = self.killer.kill();
    }
}

/// The shell to run: PowerShell on Windows (pwsh when installed), else the login shell.
fn shell() -> CommandBuilder {
    #[cfg(windows)]
    {
        let pwsh = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).any(|d| d.join("pwsh.exe").is_file()))
            .unwrap_or(false);
        let mut c = CommandBuilder::new(if pwsh { "pwsh.exe" } else { "powershell.exe" });
        c.arg("-NoLogo");
        c
    }
    #[cfg(not(windows))]
    {
        let sh = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let mut c = CommandBuilder::new(sh);
        c.arg("-l");
        c
    }
}

impl Term {
    /// Starts the shell in `cwd`. `on_data` gets its output as text; `on_exit` runs once it ends.
    pub fn spawn(
        id: u32,
        cwd: &Path,
        cols: u16,
        rows: u16,
        mut on_data: impl FnMut(String) + Send + 'static,
        on_exit: impl FnOnce() + Send + 'static,
    ) -> Result<Term, String> {
        let pair = native_pty_system()
            .openpty(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("Could not open a terminal: {e}"))?;
        let mut cmd = shell();
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("Could not start the shell: {e}"))?;
        drop(pair.slave);
        let killer = child.clone_killer();
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            let mut pending = Vec::new();
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                pending.extend_from_slice(&buf[..n]);
                let text = take_utf8(&mut pending);
                if !text.is_empty() {
                    on_data(text);
                }
            }
        });
        std::thread::spawn(move || {
            let _ = child.wait();
            on_exit();
        });
        Ok(Term { id, master: pair.master, writer, killer })
    }

    pub fn write(&mut self, data: &str) -> Result<(), String> {
        self.writer.write_all(data.as_bytes()).and_then(|_| self.writer.flush()).map_err(|e| e.to_string())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.master
            .resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())
    }
}

/// Takes the decodable text from the front of `bytes`, leaving a character split across
/// reads for the next one. Invalid bytes become U+FFFD.
fn take_utf8(bytes: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(bytes) {
            Ok(s) => {
                out.push_str(s);
                bytes.clear();
                return out;
            }
            Err(e) => {
                let good = e.valid_up_to();
                out.push_str(std::str::from_utf8(&bytes[..good]).unwrap());
                match e.error_len() {
                    None => {
                        bytes.drain(..good);
                        return out;
                    }
                    Some(bad) => {
                        out.push('\u{FFFD}');
                        bytes.drain(..good + bad);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{take_utf8, Term};
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn runs_a_shell_in_the_folder_and_reports_its_exit() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let (etx, erx) = mpsc::channel();
        let mut t = Term::spawn(1, dir.path(), 80, 24, move |s| tx.send(s).unwrap_or(()), move || etx.send(()).unwrap()).unwrap();
        t.write("echo morphe-ok\r").unwrap();
        let mut seen = String::new();
        let mut answered = false;
        // The typed command echoes back too, so the text shows up twice once it has run.
        while seen.matches("morphe-ok").count() < 2 {
            let more = rx.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("no output from the shell; got {seen:?}"));
            seen.push_str(&more);
            // Windows ConPTY asks where the cursor is before it shows anything; answer as xterm.js would.
            if !answered && seen.contains("\u{1b}[6n") {
                t.write("\u{1b}[1;1R").unwrap();
                answered = true;
            }
        }
        t.write("exit\r").unwrap();
        erx.recv_timeout(Duration::from_secs(20)).expect("shell did not exit");
    }

    #[test]
    fn keeps_a_split_character_for_the_next_read() {
        let euro = "€".as_bytes(); // 3 bytes
        let mut b = [b"a".as_slice(), &euro[..2]].concat();
        assert_eq!(take_utf8(&mut b), "a");
        assert_eq!(b, &euro[..2]);
        b.extend_from_slice(&euro[2..]);
        assert_eq!(take_utf8(&mut b), "€");
        assert!(b.is_empty());
    }

    #[test]
    fn replaces_invalid_bytes() {
        let mut b = vec![b'x', 0xff, b'y'];
        assert_eq!(take_utf8(&mut b), "x\u{FFFD}y");
        assert!(b.is_empty());
    }
}
