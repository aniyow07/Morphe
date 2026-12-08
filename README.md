<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="96" height="96" alt="Morphe icon">

# Morphe

A live, read-only diff viewer for your git working tree.

[![Latest release](https://img.shields.io/github/v/release/aniyow07/Morphe?label=release&color=8f8df4)](https://github.com/aniyow07/Morphe/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/aniyow07/Morphe/total?color=8f8df4)](https://github.com/aniyow07/Morphe/releases)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)
![Built with Tauri 2](https://img.shields.io/badge/Tauri-2-555?logo=tauri)
![Rust](https://img.shields.io/badge/Rust-libgit2-555?logo=rust)

[Download for Windows](https://github.com/aniyow07/Morphe/releases/latest) · [Features](#features) · [Building](#building) · [How it works](#how-it-works)

</div>

---

Morphe shows the diff between your working tree and `HEAD`, and updates it every time a file is saved. It never stages, commits or writes to the repository. Keep it open next to your editor or any coding agent (Claude Code, Codex, Cursor, Aider and others) to see each edit as it happens. It only watches files and git, so it works the same whoever makes the change.

## Features

**Changes**
- Staged, unstaged and untracked files, with renames. Each file shows its status, `+`/`−` counts and whether it's staged.
- Updates on save from a file watcher (no polling). Files that just changed flash briefly. **Follow latest edit** opens each file as it changes.
- **Compare with** a branch to see everything since you branched off it, committed or not.

**Diffs**
- Unified or side by side, with syntax and word-level highlighting. Drag the middle line to resize the sides.
- Unchanged runs collapse, labelled with the function or heading they're in.
- Markdown preview, find in file, ignore whitespace, line wrap.
- A change map beside the scrollbar; `N` and `P` step through changes.
- Click a line number (Shift-click for a range) to copy a `@path#L10-20` reference, copy the code, or open it in VS Code, Cursor or Zed.

**Review**
- Mark files **Viewed**. The mark clears if the file changes again. **Hide viewed** leaves only what's left to look at, and the title bar counts it.

**History**
- Commits on any local branch, grouped by day. Open one to see its files and diffs.
- **All files** shows the repository as a folder tree, for the working tree or any commit. A second button also lists gitignored files, dimmed. Ignored folders like `node_modules` aren't read until you expand them.

**Terminal**
- ``Ctrl+` `` opens a terminal panel running PowerShell (or your login shell on macOS and Linux) in the repository folder.
- Open more with ``Ctrl+Shift+` ``, split side by side with `Ctrl+Shift+5`, and switch from the list on the right, where you can also rename or close them.

**Settings**
- Eight themes (five dark, three light), following the OS or fixed. Diff text size, tab width, row density, reduced motion, reopen last repository.

## Install

**Windows:** download `Morphe_x.y.z_x64-setup.exe` (or the `.msi`) from the [latest release](https://github.com/aniyow07/Morphe/releases/latest) and run it. The installer isn't code-signed yet, so SmartScreen may ask you to confirm: choose **More info**, then **Run anyway**.

**macOS and Linux:** no prebuilt packages yet. [Build from source](#building); `npm run tauri build` produces a `.dmg`, or a `.deb` and `.AppImage`.

Open a repository from the start screen, or pass a path: `morphe C:\path\to\repo`. Any folder inside a repository works.

## Keyboard

| Key | Action |
|---|---|
| `J` / `K` | Next / previous file |
| `Shift+J` / `Shift+K` | Next / previous commit, in History |
| `N` / `P` | Next / previous change in the file |
| `V` | Mark the file viewed |
| `U` | Next file not viewed |
| `C` | Copy the path, or a reference to the selected lines |
| `O` | Open in your editor |
| `S` / `W` | Side by side / wrap lines |
| `E` | Show all unchanged lines |
| `/` | Filter files (`Esc` clears) |
| `Ctrl+P` | Jump to a file |
| `Ctrl+Shift+P` | Run a command |
| `Ctrl+F` | Find in the file |
| `Ctrl+=` / `Ctrl+-` | Larger / smaller diff text |
| ``Ctrl+` `` | Show or hide the terminal |
| ``Ctrl+Shift+` `` / `Ctrl+Shift+5` | New terminal / split terminal |
| `Ctrl+PageUp` / `Ctrl+PageDown` | Previous / next terminal |
| `Ctrl+,` | Settings |
| `?` | All shortcuts |

On macOS, use `⌘` for `Ctrl` except in the terminal shortcuts.

## Building

You need Rust 1.85+, Node 20+, and the [Tauri 2 prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
npm install
npm run tauri dev                      # run with hot reload
npm run tauri dev -- -- C:\path\repo   # open a repository on start
npm run tauri build                    # release build and installers
cd src-tauri && cargo test             # tests
```

The icon source is `src-tauri/icons/icon-source.svg`. Export it to a 1024×1024 PNG and run `npx tauri icon <png>` to regenerate the sizes.

## How it works

```
src-tauri/src/
  git.rs       status and per-file diffs (libgit2), word-level emphasis
  session.rs   the open repository: cached results, partial and full rescans
  history.rs   branches, paged commit log, a commit's files and diffs
  watch.rs     file watcher, 150 ms debounce, drops ignored paths
  terminal.rs  shells in pseudo-terminals (portable-pty)
  store.rs     recent repositories and viewed marks, as JSON in app data
  lib.rs       Tauri commands and events
src/
  main.ts, state.ts, ui/, styles/tokens.css
```

**Scanning.** All git work is in Rust through libgit2; Morphe never runs `git`. It diffs `HEAD` against the index and the index against the working tree, so unchanged files cost a `stat` and staged state comes free. Git's filters are applied, so `core.autocrlf` doesn't make every file look changed.

**Updates.** One recursive watch on the repository. An edited file rescans only that path. A change to the index, `HEAD` or refs triggers a full rescan, but each file's diff is only rebuilt if its blob ids, size, mtime or status changed. Index rewrites that only refresh stat data cost one index read. The frontend patches the list in place and keeps the diff scrolled to the same line.

**Rendering.** No framework. Diffs render in 200-line chunks, so a 20,000-line diff keeps a small DOM. Highlighting loads one grammar per language on demand and is skipped above 5,000 lines. Morphe makes no network requests; remote images in Markdown show their alt text.

**History** walks commits newest first and resumes each page of 100 where the last stopped. A commit's file list loads first and each diff is built when you open it.

**Viewed marks** are stored per repository as `path → diff hash`, so a mark stops matching when the diff changes.

**Speed.** `cargo run --release --example bench -- <repo>` times the scans. On a 25,000-file repository with 60 changed files (Windows 11, NTFS):

| | time |
|---|---|
| open and first scan | 2.5 s |
| full rescan (after a commit or `git add`) | 2.5 s |
| index rewritten with the same entries | 20 ms |
| one edited file | 24 ms |

The full scan is bound by walking the tree: a plain `std::fs` walk takes 1.7 s on the same machine.

**Limits.** Files over 2 MB show a notice instead of a diff. Diffs over 20,000 lines are cut off, with exact `+`/`−` counts.

## UI work without the app

`src/dev/mock.ts` stands in for the Rust side in a browser. Dump a repository to a fixture, then open the dev server with `?mock`:

```bash
cd src-tauri && cargo run --example dump -- C:\path\repo > ../.mock/fixture.json
npm run dev    # then open http://localhost:1420/?mock&select=path/to/file
```
