// The built-in terminal, laid out like VS Code's: any number of terminals, each a shell in the
// repository folder. A terminal can be split side by side; the list on the right (shown once
// there's more than one) switches between them. xterm.js loads on first open, so the app
// starts as fast as before.
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { api, events } from "../api";
import { esc, h, icon } from "../dom";
import { savePrefs, state, subscribe } from "../state";

const SHELL = navigator.userAgent.includes("Windows") ? "PowerShell" : "Shell";

type Xterm = { Terminal: typeof Terminal; FitAddon: typeof FitAddon };
let xtermLib: Promise<Xterm> | null = null;
const loadXterm = () =>
  (xtermLib ??= Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]).then(([a, b]) => ({
    Terminal: a.Terminal,
    FitAddon: b.FitAddon,
  })));

interface Pane {
  id: number; // the shell's id; 0 until it has started
  name: string;
  term: Terminal;
  fit: FitAddon;
  el: HTMLElement;
  /** Share of its group's width. */
  grow: number;
}
/** One entry in the list: a terminal, or several split side by side. */
interface Group {
  panes: Pane[];
  active: number;
  el: HTMLElement;
}

export function terminalPanel() {
  const title = h("div", { class: "term-title" });
  const btn = (ic: string, label: string, kbd?: string) => h("button", { class: "tgl", html: ic, "aria-label": label, "data-tip": label, "data-kbd": kbd });
  const newBtn = btn(icon.plus, "New terminal", "Ctrl+Shift+`");
  const splitBtn = btn(icon.split, "Split terminal", "Ctrl+Shift+5");
  const killBtn = btn(icon.trash, "Kill terminal");
  const hideBtn = btn(icon.close, "Hide panel", "Ctrl+`");
  const grip = h("div", { class: "term-grip", role: "separator", "aria-orientation": "horizontal", "aria-label": "Resize terminal", tabindex: "0" });
  const stage = h("div", { class: "term-stage" });
  const list = h("div", { class: "term-list", role: "listbox", "aria-label": "Terminals" });
  const el = h(
    "section",
    { class: "term", "aria-label": "Terminal", hidden: true },
    grip,
    h("div", { class: "term-head" }, title, h("span", { class: "term-sp" }), newBtn, splitBtn, killBtn, hideBtn),
    h("div", { class: "term-body" }, stage, list),
  );

  const groups: Group[] = [];
  let current = -1;
  let open = false;
  let repo = ""; // the repository the shells run in
  let shownTheme = "";
  const byId = new Map<number, Pane>();

  const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  /** Colors from the app's tokens, so terminals follow the theme. */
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
  const themeKey = () => `${document.documentElement.dataset.theme}|${document.documentElement.dataset.palette ?? ""}`;
  const allPanes = () => groups.flatMap((g) => g.panes);
  /** "PowerShell", then the lowest number not in use, so names stay small as terminals come and go. */
  const freeName = () => {
    const used = new Set(allPanes().map((p) => p.name));
    if (!used.has(SHELL)) return SHELL;
    let n = 2;
    while (used.has(`${SHELL} ${n}`)) n++;
    return `${SHELL} ${n}`;
  };
  const activePane = (): Pane | undefined => groups[current]?.panes[groups[current].active];

  function syncTheme() {
    if (themeKey() === shownTheme) return;
    shownTheme = themeKey();
    const t = theme();
    for (const p of allPanes()) p.term.options.theme = t;
  }
  document.addEventListener("morphe:theme", syncTheme);

  // One listener each for every shell's output and exit.
  events.onTermData((id, data) => byId.get(id)?.term.write(data));
  events.onTermExit((id) => {
    const p = byId.get(id);
    if (p) remove(p, false); // like VS Code: a shell that ends closes its terminal
  });

  /** Keys the terminal panel handles itself; the rest go to the shell. */
  function panelKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return false;
    const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
    if (ctrl && e.code === "Backquote") return true; // toggle / new: handled by the app's key handler
    if (ctrl && e.shiftKey && e.code === "Digit5") return split(), true;
    if (ctrl && !e.shiftKey && (e.key === "PageUp" || e.key === "PageDown")) return step(e.key === "PageUp" ? -1 : 1), true;
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const g = groups[current];
      if (g && g.panes.length > 1) return focusPane(g, Math.min(Math.max(g.active + (e.key === "ArrowLeft" ? -1 : 1), 0), g.panes.length - 1)), true;
    }
    return false;
  }

  async function makePane(): Promise<Pane> {
    const { Terminal, FitAddon } = await loadXterm();
    if (!shownTheme) shownTheme = themeKey();
    const term = new Terminal({ fontFamily: css("--font-code"), fontSize: 12.5, lineHeight: 1.25, cursorBlink: true, scrollback: 5000, theme: theme() });
    const fit = new FitAddon();
    term.loadAddon(fit);
    const pane: Pane = { id: 0, name: freeName(), term, fit, el: h("div", { class: "term-pane" }), grow: 1 };
    term.onData((d) => pane.id && api.termWrite(pane.id, d).catch(() => {}));
    term.onResize(({ cols, rows }) => pane.id && api.termResize(pane.id, cols, rows).catch(() => {}));
    term.attachCustomKeyEventHandler((e) => {
      if (!panelKey(e)) return true;
      if (!(e.ctrlKey && e.code === "Backquote")) e.preventDefault();
      return false;
    });
    term.textarea?.addEventListener("focus", () => {
      for (const g of groups) {
        const i = g.panes.indexOf(pane);
        if (i >= 0 && (g.active !== i || groups[current] !== g)) {
          g.active = i;
          current = groups.indexOf(g);
          render();
        }
      }
    });
    return pane;
  }

  async function startShell(pane: Pane) {
    pane.fit.fit();
    try {
      pane.id = await api.termOpen(pane.term.cols, pane.term.rows);
      byId.set(pane.id, pane);
    } catch (e) {
      pane.term.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
    }
  }

  function mount(pane: Pane) {
    if (!pane.term.element) {
      pane.term.open(pane.el);
      new ResizeObserver(() => pane.el.offsetWidth && pane.fit.fit()).observe(pane.el);
    }
  }

  /** A new terminal in its own entry. */
  async function create() {
    repo = state.root;
    const pane = await makePane();
    const g: Group = { panes: [pane], active: 0, el: h("div", { class: "term-group" }) };
    groups.push(g);
    current = groups.length - 1;
    render();
    mount(pane);
    await startShell(pane);
    pane.term.focus();
  }

  /** Another terminal beside the current one. */
  async function split() {
    const g = groups[current];
    if (!g) return create();
    const pane = await makePane();
    g.panes.splice(g.active + 1, 0, pane);
    g.active += 1;
    render();
    mount(pane);
    await startShell(pane);
    pane.term.focus();
  }

  /** Close a terminal and end its shell (unless the shell already ended). */
  function remove(pane: Pane, kill = true) {
    const gi = groups.findIndex((g) => g.panes.includes(pane));
    if (gi < 0) return;
    const g = groups[gi];
    if (kill && pane.id) api.termClose(pane.id).catch(() => {});
    byId.delete(pane.id);
    pane.term.dispose();
    pane.el.remove();
    g.panes.splice(g.panes.indexOf(pane), 1);
    if (!g.panes.length) {
      groups.splice(gi, 1);
      g.el.remove();
      if (current >= groups.length) current = groups.length - 1;
    } else g.active = Math.min(g.active, g.panes.length - 1);
    if (!groups.length) return hide();
    render();
    activePane()?.term.focus();
  }

  function removeAll() {
    for (const p of allPanes()) {
      byId.delete(p.id);
      p.term.dispose();
    }
    groups.length = 0;
    current = -1;
    stage.replaceChildren();
  }

  function step(by: number) {
    if (groups.length < 2) return;
    current = (current + by + groups.length) % groups.length;
    render();
    activePane()?.term.focus();
  }

  function focusPane(g: Group, i: number) {
    g.active = i;
    current = groups.indexOf(g);
    render();
    g.panes[i].term.focus();
  }

  function rename(pane: Pane, row: HTMLElement) {
    const input = h("input", { class: "term-rename", value: pane.name, "aria-label": "Terminal name" }) as HTMLInputElement;
    const name = row.querySelector(".term-name")!;
    name.replaceWith(input);
    input.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      if (save && input.value.trim()) pane.name = input.value.trim();
      render();
      pane.term.focus();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      else if (e.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true));
  }

  /** Lay out the shown group's panes and the list on the right. */
  function render() {
    stage.replaceChildren();
    const g = groups[current];
    if (g) {
      g.el.replaceChildren();
      g.panes.forEach((p, i) => {
        if (i) g.el.append(splitter(g, i));
        p.el.style.flexGrow = String(p.grow);
        p.el.classList.toggle("is-active", i === g.active && g.panes.length > 1);
        g.el.append(p.el);
      });
      stage.append(g.el);
    }
    const p = activePane();
    title.innerHTML = `${icon.terminal}<span>${esc(p?.name ?? SHELL)}</span><span class="term-where">${esc(state.name)}</span>`;
    const many = allPanes().length > 1;
    list.hidden = !many;
    killBtn.hidden = !p;
    if (!many) return;
    const rows: HTMLElement[] = [];
    groups.forEach((grp, gi) =>
      grp.panes.forEach((pane, pi) => {
        const branch = grp.panes.length < 2 ? "" : pi === 0 ? "┌" : pi === grp.panes.length - 1 ? "└" : "├";
        const sel = gi === current && pi === grp.active;
        const kill = h("button", { class: "term-kill", html: icon.trash, "aria-label": `Kill ${pane.name}`, "data-tip": "Kill terminal" });
        const row = h(
          "div",
          { class: `term-row${sel ? " is-sel" : ""}`, role: "option", "aria-selected": String(sel), "data-tip": "Double-click to rename" },
          branch ? h("span", { class: "term-branch" }, branch) : null,
          h("span", { class: "term-ic", html: icon.terminal }),
          h("span", { class: "term-name" }, pane.name),
          kill,
        );
        kill.addEventListener("click", (e) => (e.stopPropagation(), remove(pane)));
        row.addEventListener("click", () => focusPane(grp, pi));
        row.addEventListener("dblclick", () => rename(pane, row));
        rows.push(row);
      }),
    );
    list.replaceChildren(...rows);
  }

  /** The line between two split panes; drag it to share the width differently. */
  function splitter(g: Group, i: number) {
    const s = h("div", { class: "term-split" });
    s.addEventListener("pointerdown", (e) => {
      s.setPointerCapture(e.pointerId);
      s.classList.add("dragging");
      const [a, b] = [g.panes[i - 1], g.panes[i]];
      const total = a.grow + b.grow;
      const left = a.el.getBoundingClientRect().left;
      const width = a.el.offsetWidth + b.el.offsetWidth;
      const move = (ev: PointerEvent) => {
        const share = Math.min(Math.max((ev.clientX - left) / width, 0.15), 0.85);
        a.grow = total * share;
        b.grow = total - a.grow;
        a.el.style.flexGrow = String(a.grow);
        b.el.style.flexGrow = String(b.grow);
      };
      s.addEventListener("pointermove", move);
      s.addEventListener("pointerup", () => (s.classList.remove("dragging"), s.removeEventListener("pointermove", move)), { once: true });
    });
    return s;
  }

  function setHeight(px: number) {
    state.prefs.termHeight = Math.round(Math.min(Math.max(px, 120), window.innerHeight - 200));
    el.style.height = `${state.prefs.termHeight}px`;
  }

  async function show() {
    open = true;
    el.hidden = false;
    setHeight(state.prefs.termHeight);
    if (repo && repo !== state.root) closeAll();
    if (!groups.length) await create();
    else {
      render();
      for (const p of groups[current].panes) p.fit.fit();
      activePane()?.term.focus();
    }
  }

  function hide() {
    open = false;
    el.hidden = true;
    (document.querySelector(".file-list") as HTMLElement | null)?.focus();
  }

  /** End every shell (the repository changed; the backend has already ended them). */
  function closeAll() {
    removeAll();
    repo = "";
  }

  newBtn.addEventListener("click", () => create());
  splitBtn.addEventListener("click", () => split());
  killBtn.addEventListener("click", () => {
    const p = activePane();
    if (p) remove(p);
  });
  hideBtn.addEventListener("click", hide);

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
    if (state.screen !== "repo" && state.screen !== "loading") {
      if (open) hide();
      if (groups.length) closeAll();
    } else if (state.screen === "repo" && repo && repo !== state.root) {
      // Switched repository: its shells are gone; start fresh in the new folder if the panel is up.
      closeAll();
      if (open) create();
    }
  });

  return {
    el,
    toggle: () => (open ? hide() : show()),
    /** Ctrl+Shift+`: a new terminal, opening the panel if needed. */
    create: async () => {
      // Opening an empty panel already starts one.
      const had = groups.length > 0 && repo === state.root;
      if (!open) await show();
      if (had) await create();
    },
    get isOpen() {
      return open;
    },
  };
}
