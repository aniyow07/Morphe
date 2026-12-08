// The built-in terminal: a panel under the workspace running a real shell in the repository
// folder. xterm.js loads on first open, so the app starts as fast as before.
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { api, events } from "../api";
import { esc, h, icon } from "../dom";
import { savePrefs, state, subscribe } from "../state";

const SHELL = navigator.userAgent.includes("Windows") ? "PowerShell" : "Shell";

export function terminalPanel() {
  const title = h("div", { class: "term-title" });
  const note = h("span", { class: "term-note", hidden: true }, "Shell exited. Press Enter to start a new one.");
  const restartBtn = h("button", { class: "tgl", html: icon.restart, "aria-label": "Restart shell", "data-tip": "Restart shell" });
  const closeBtn = h("button", { class: "tgl", html: icon.close, "aria-label": "Hide terminal", "data-tip": "Hide terminal", "data-kbd": "Ctrl+`" });
  const grip = h("div", { class: "term-grip", role: "separator", "aria-orientation": "horizontal", "aria-label": "Resize terminal", tabindex: "0" });
  const host = h("div", { class: "term-host" });
  const el = h(
    "section",
    { class: "term", "aria-label": "Terminal", hidden: true },
    grip,
    h("div", { class: "term-head" }, title, note, h("span", { class: "term-sp" }), restartBtn, closeBtn),
    host,
  );

  let term: Terminal | null = null;
  let fit: FitAddon | null = null;
  let id = 0; // the running shell; 0 when none
  let exited = false;
  let open = false;
  let repo = ""; // the repository the shell was started in
  let shownTheme = "";

  /** Recolor when the app's theme changed (picked in the app, or the OS switched). */
  function syncTheme() {
    const d = document.documentElement.dataset;
    const key = `${d.theme}|${d.palette ?? ""}`;
    if (term && key !== shownTheme) {
      shownTheme = key;
      term.options.theme = theme();
    }
  }
  document.addEventListener("morphe:theme", syncTheme);

  const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  /** Colors from the app's tokens, so the terminal follows the theme. */
  const theme = () => ({
    background: css("--bg-sidebar"),
    foreground: css("--text"),
    cursor: css("--accent"),
    cursorAccent: css("--bg-sidebar"),
    selectionBackground: css("--accent-soft"),
    black: css("--surface-active"),
    brightBlack: css("--text-faint"),
    red: css("--st-d"),
    brightRed: css("--del-sign"),
    green: css("--st-a"),
    brightGreen: css("--add-sign"),
    yellow: css("--st-m"),
    brightYellow: css("--syn-number"),
    blue: css("--st-u"),
    brightBlue: css("--syn-type"),
    magenta: css("--st-r"),
    brightMagenta: css("--syn-attr"),
    cyan: css("--syn-type"),
    brightCyan: css("--syn-type"),
    white: css("--text-muted"),
    brightWhite: css("--text"),
  });

  async function ensureTerm() {
    if (term) return term;
    const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]);
    term = new Terminal({
      fontFamily: css("--font-code"),
      fontSize: 12.5,
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: false,
      theme: theme(),
    });
    const d = document.documentElement.dataset;
    shownTheme = `${d.theme}|${d.palette ?? ""}`;
    fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.onData((d) => {
      if (exited) {
        if (d === "\r") start();
        return;
      }
      if (id) api.termWrite(id, d).catch(() => {});
    });
    term.onResize(({ cols, rows }) => id && api.termResize(id, cols, rows).catch(() => {}));
    // Ctrl+` hides the panel even with the terminal focused; the app's other shortcuts don't reach the shell.
    term.attachCustomKeyEventHandler((e) => !(e.type === "keydown" && e.ctrlKey && e.code === "Backquote"));
    events.onTermData((from, data) => from === id && term!.write(data));
    events.onTermExit((from) => {
      if (from !== id) return;
      id = 0;
      exited = true;
      note.hidden = false;
    });
    new ResizeObserver(() => open && fit!.fit()).observe(host);
    return term;
  }

  async function start() {
    const t = await ensureTerm();
    exited = false;
    note.hidden = true;
    id = 0;
    t.reset();
    fit!.fit();
    repo = state.root;
    try {
      id = await api.termOpen(t.cols, t.rows);
    } catch (e) {
      t.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
      exited = true;
      note.hidden = false;
    }
  }

  function setHeight(px: number) {
    state.prefs.termHeight = Math.round(Math.min(Math.max(px, 120), window.innerHeight - 200));
    el.style.height = `${state.prefs.termHeight}px`;
  }

  async function show() {
    open = true;
    el.hidden = false;
    setHeight(state.prefs.termHeight);
    const t = await ensureTerm();
    if (!id || repo !== state.root) await start();
    else fit!.fit();
    t.focus();
  }

  function hide() {
    open = false;
    el.hidden = true;
    // Back to where the keyboard was before: the file list or diff.
    (document.querySelector(".file-list") as HTMLElement | null)?.focus();
  }

  const toggle = () => (open ? hide() : show());

  restartBtn.addEventListener("click", () => start().then(() => term?.focus()));
  closeBtn.addEventListener("click", hide);

  grip.addEventListener("pointerdown", (e) => {
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("dragging");
    const startY = e.clientY;
    const startH = state.prefs.termHeight;
    const move = (ev: PointerEvent) => setHeight(startH - (ev.clientY - startY));
    grip.addEventListener("pointermove", move);
    grip.addEventListener(
      "pointerup",
      () => {
        grip.classList.remove("dragging");
        grip.removeEventListener("pointermove", move);
        savePrefs();
      },
      { once: true },
    );
  });
  grip.addEventListener("dblclick", () => (setHeight(260), savePrefs()));
  grip.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    setHeight(state.prefs.termHeight + (e.key === "ArrowUp" ? 16 : -16));
    savePrefs();
  });

  subscribe(() => {
    syncTheme();
    title.innerHTML = `${icon.terminal}<span>${SHELL}</span><span class="term-where">${esc(state.name)}</span>`;
    if (state.screen !== "repo" && state.screen !== "loading") {
      // Back on the welcome screen: the backend already ended the shell.
      if (open) hide();
      id = 0;
      repo = "";
    } else if (open && state.screen === "repo" && repo && repo !== state.root) start(); // switched repository
  });

  return { el, toggle, get isOpen() { return open; } };
}
