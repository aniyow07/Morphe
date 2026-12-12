// Blame on hover: rest the pointer on a diff line and, like Zed's inline blame, faint text at
// the end of the line says who last changed it, when, and why.
// Blame comes from the diff's old side (HEAD or the merge base). It starts in the background
// when a file is shown and streams in, so it never holds up the diff and a hovered line
// answers as soon as git reaches it. Added lines are the user's own edits and need no git.
import { api, type BlameCommit } from "../api";
import { h } from "../dom";
import { state } from "../state";

const DWELL = 350;
const FOLLOW = 90;
const FADE = 140;
const LOADING_AFTER = 400;
const MSG_MAX = 72;
const DAY = 86_400;
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

/** Each unit is used below its limit, counted in its size. */
const UNITS: [limit: number, size: number, unit: Intl.RelativeTimeFormatUnit][] = [
  [60, 1, "second"],
  [3600, 60, "minute"],
  [DAY, 3600, "hour"],
  [DAY * 7, DAY, "day"],
  [DAY * 30, DAY * 7, "week"],
  [DAY * 365, DAY * 30, "month"],
  [Infinity, DAY * 365, "year"],
];

function ago(t: number): string {
  const s = Math.max(0, Date.now() / 1000 - t);
  const [, size, unit] = UNITS.find(([limit]) => s < limit)!;
  return rtf.format(-Math.round(s / size), unit);
}

type Target = { kind: "old"; line: number } | { kind: "new" };

/** Which line the pointer is on, and whether it exists in the old side. */
function targetOf(el: HTMLElement, plain: boolean): { cell: HTMLElement; key: string; t: Target } | null {
  const row = el.closest<HTMLElement>(".ln, .sr");
  if (!row) return null;
  const o = row.dataset.o;
  if (row.classList.contains("sr")) {
    const half = el.closest<HTMLElement>(".sr > span");
    if (!half) return null;
    const right = Array.prototype.indexOf.call(row.children, half) >= 3;
    const cell = row.children[right ? 5 : 2] as HTMLElement;
    if (cell.classList.contains("e")) return null;
    if (right && cell.classList.contains("a")) return { cell, key: `${row.dataset.n}+`, t: { kind: "new" } };
    return o ? { cell, key: `${o}${right ? ">" : "<"}`, t: { kind: "old", line: Number(o) } } : null;
  }
  const cell = row.querySelector<HTMLElement>(".cd");
  if (!cell) return null;
  if (row.classList.contains("a")) return { cell, key: `${row.dataset.n}+`, t: { kind: "new" } };
  const line = plain ? row.dataset.n : o;
  return line ? { cell, key: line, t: { kind: "old", line: Number(line) } } : null;
}

type Answer = { commit: BlameCommit | null } | { error: string };

export function blameHover(scroller: HTMLElement, current: () => { path: string; plain: boolean; blame: boolean } | null) {
  const tag = h("span", { class: "blame-inline", "aria-hidden": "true" });
  /** Answers for the shown file, by old-side line; settled ones are also in `known`. */
  let file = { path: "", asked: new Map<number, Promise<Answer>>(), known: new Map<number, Answer>() };
  let timer = 0;
  let wait = 0;
  let fade = 0;
  let at = "";

  /** Fade the text out, then take it off the line. */
  function hide() {
    clearTimeout(timer);
    clearTimeout(wait);
    at = "";
    if (!tag.isConnected || tag.classList.contains("out")) return;
    tag.classList.add("out");
    fade = window.setTimeout(() => tag.remove(), FADE);
  }

  /** Start blaming the shown file (call after each render; the backend keeps one job per file). */
  function prefetch() {
    const c = current();
    if (!state.prefs.blame || !c?.blame) return;
    file = { path: c.path, asked: new Map(), known: new Map() };
    api.startBlame(c.path).catch(() => {});
  }

  function ask(path: string, line: number): Promise<Answer> {
    if (file.path !== path) prefetch();
    let p = file.asked.get(line);
    if (!p) {
      const f = file;
      p = api.blameLine(path, line).then(
        (commit): Answer => ({ commit }),
        (e): Answer => ({ error: String(e) }),
      );
      p.then((a) => f.known.set(line, a));
      file.asked.set(line, p);
    }
    return p;
  }

  /** Fill the inline text; false when there is nothing to say about that line. */
  function render(t: Target, a: Answer | undefined) {
    tag.removeAttribute("title");
    tag.classList.toggle("wait", t.kind === "old" && (!a || "error" in a));
    if (t.kind === "new") tag.textContent = state.base ? `You, not in ${state.base} yet` : "You, uncommitted";
    else if (!a) tag.textContent = "Loading blame…";
    else if ("error" in a) {
      tag.textContent = "Blame unavailable";
      tag.title = a.error;
    } else if (!a.commit) return false;
    else {
      const c = a.commit;
      const msg = c.summary.length > MSG_MAX ? `${c.summary.slice(0, MSG_MAX - 1).trimEnd()}…` : c.summary;
      tag.textContent = `${c.author || "Unknown author"}, ${ago(c.time)}${msg ? ` • ${msg}` : ""}`;
      const date = new Date(c.time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      tag.title = `${c.id.slice(0, 7)}, ${date}${c.summary.length > MSG_MAX ? `\n${c.summary}` : ""}`;
    }
    return true;
  }

  /** Put the text on `cell`. Moving to another line replays the short fade-in there;
   *  updating the same line (loading, then the answer) just swaps the words. */
  function show(t: Target, a: Answer | undefined, cell: HTMLElement) {
    clearTimeout(fade);
    if (!render(t, a)) return void tag.remove();
    tag.classList.remove("out");
    if (tag.parentElement !== cell) cell.append(tag);
  }

  scroller.addEventListener("pointermove", (e) => {
    const c = current();
    const hit = state.prefs.blame && c?.blame && e.buttons === 0 ? targetOf(e.target as HTMLElement, c.plain) : null;
    if (!hit) return hide();
    if (hit.key === at) return;
    clearTimeout(timer);
    clearTimeout(wait);
    const key = (at = hit.key);
    // Ask right away, so the pause overlaps with git's work.
    const line = hit.t.kind === "old" ? hit.t.line : 0;
    const p = hit.t.kind === "old" ? ask(c!.path, line) : null;
    // The first line waits for the pointer to rest; once text is showing, it follows the
    // pointer from line to line almost at once, and stays put in between (no flicker).
    const shown = tag.isConnected && !tag.classList.contains("out");
    timer = window.setTimeout(() => {
      if (at !== key || !hit.cell.isConnected) return;
      const known = file.known.get(line);
      if (!p || known) return show(hit.t, known, hit.cell);
      // Only say "Loading" if git is slow; a quick answer goes straight in.
      wait = window.setTimeout(() => at === key && hit.cell.isConnected && show(hit.t, undefined, hit.cell), LOADING_AFTER);
      p.then((a) => {
        clearTimeout(wait);
        if (at === key && hit.cell.isConnected) show(hit.t, a, hit.cell);
      });
    }, shown ? FOLLOW : DWELL);
  });
  scroller.addEventListener("pointerleave", hide);
  scroller.addEventListener("scroll", hide, { passive: true });
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("keydown", hide, true);

  return { prefetch, hide };
}
