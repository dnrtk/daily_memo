// IME の変換中文字が画面左上に出る不具合の調査用。原因が分かったら外す。
//
// compositionstart のたびに、その瞬間の状態(フォーカス・DOM 選択範囲・キャレット座標・
// ウィンドウ状態)と、直前数秒のイベント履歴・長時間タスクを記録する。
// Ctrl+Alt+Shift+I で記録(新しい順)を JSON でクリップボードにコピーする。
// 入力した文字そのものは記録しない(文字数のみ)。

import { getCurrentWindow } from "@tauri-apps/api/window";

const STORE_KEY = "ime-diag";
const MAX_ENTRIES = 30;
const HISTORY_MS = 10_000;

interface Ev {
  t: number;
  type: string;
  detail?: string;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const history: Ev[] = [];
let lastWindowFocus = 0;

const now = () => Math.round(performance.now());

function push(type: string, detail?: string) {
  const t = now();
  history.push({ t, type, detail });
  while (history.length > 0 && t - history[0].t > HISTORY_MS) history.shift();
  if (history.length > 200) history.splice(0, history.length - 200);
}

function desc(n: Node | null | undefined): string {
  if (!n) return "null";
  if (n.nodeType === Node.TEXT_NODE) return `#text(${(n.textContent ?? "").length})<${desc(n.parentNode)}`;
  if (!(n instanceof Element)) return n.nodeName;
  const cls = typeof n.className === "string" && n.className ? `.${n.className.trim().split(/\s+/).slice(0, 3).join(".")}` : "";
  const id = n.id ? `#${n.id}` : "";
  return `${n.tagName.toLowerCase()}${id}${cls}`;
}

function rect(r: DOMRect | null | undefined): Rect | null {
  if (!r) return null;
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}

const isZero = (r: Rect | null) => !r || (r.x === 0 && r.y === 0 && r.w === 0 && r.h === 0);

function measure() {
  const active = document.activeElement;
  const sel = document.getSelection();
  const rangeCount = sel?.rangeCount ?? 0;
  let rangeRect: Rect | null = null;
  let rangeRects = 0;
  if (sel && rangeCount > 0) {
    const r = sel.getRangeAt(0);
    rangeRect = rect(r.getBoundingClientRect());
    rangeRects = r.getClientRects().length;
  }
  const cmEditor = active instanceof Element ? active.closest(".cm-editor") : null;
  const cmCursor = cmEditor?.querySelector(".cm-cursorLayer .cm-cursor, .cm-cursor-primary");
  const activeRendered = active instanceof Element ? active.getClientRects().length > 0 : false;
  const anchorInActive = !!(sel?.anchorNode && active && active.contains(sel.anchorNode));
  return {
    docHasFocus: document.hasFocus(),
    visibility: document.visibilityState,
    active: desc(active),
    activeRendered,
    activeRect: active instanceof Element ? rect(active.getBoundingClientRect()) : null,
    selection: {
      rangeCount,
      anchor: desc(sel?.anchorNode),
      anchorOffset: sel?.anchorOffset ?? null,
      focus: desc(sel?.focusNode),
      collapsed: sel?.isCollapsed ?? null,
      anchorInActive,
      rangeRect,
      rangeRects,
    },
    cmCursorRect: rect(cmCursor?.getBoundingClientRect()),
    cmComposing: !!cmEditor?.querySelector(".cm-content")?.hasAttribute("data-composing"),
  };
}

function snapshot(e: CompositionEvent) {
  const t = now();
  const m = measure();
  const flags: string[] = [];
  if (!m.docHasFocus) flags.push("doc-not-focused");
  if (!m.activeRendered) flags.push("active-not-rendered");
  if (m.selection.rangeCount === 0) flags.push("no-selection");
  else if (!m.selection.anchorInActive) flags.push("selection-outside-active");
  if (m.selection.rangeCount > 0 && isZero(m.selection.rangeRect) && m.selection.rangeRects === 0) flags.push("range-rect-empty");
  const recent = history.filter((h) => t - h.t <= 3000);
  const longTasks = recent.filter((h) => h.type === "longtask");
  if (longTasks.length > 0) flags.push("longtask-recent");
  const entry = {
    at: new Date().toISOString(),
    t,
    target: desc(e.target as Node),
    msSinceWindowFocus: lastWindowFocus ? t - lastWindowFocus : null,
    window: {
      label: windowLabel(),
      inner: [window.innerWidth, window.innerHeight],
      outer: [window.outerWidth, window.outerHeight],
      screenXY: [window.screenX, window.screenY],
      dpr: window.devicePixelRatio,
    },
    flags,
    atStart: m,
    afterFrame: null as ReturnType<typeof measure> | null,
    afterFirstUpdate: null as ReturnType<typeof measure> | null,
    history: recent.map((h) => ({ dt: h.t - t, type: h.type, detail: h.detail })),
  };
  entries.unshift(entry);
  if (entries.length > MAX_ENTRIES) entries.length = MAX_ENTRIES;
  requestAnimationFrame(() => {
    entry.afterFrame = measure();
    save();
  });
  pendingUpdate = entry;
  save();
}

function windowLabel(): string | null {
  try {
    return getCurrentWindow().label;
  } catch {
    return null;
  }
}

let entries: Array<Record<string, unknown> & { afterFrame: unknown; afterFirstUpdate: unknown }> = [];
let pendingUpdate: (typeof entries)[number] | null = null;

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(entries));
  } catch {
    /* 容量超過などは無視 */
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) entries = JSON.parse(raw);
  } catch {
    entries = [];
  }
}

function notice(text: string) {
  const el = document.createElement("div");
  el.textContent = text;
  el.setAttribute("role", "status");
  el.style.cssText =
    "position:fixed;right:16px;bottom:40px;z-index:9999;padding:8px 14px;border-radius:6px;" +
    "background:#222;color:#fff;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.3)";
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 3000);
}

async function copy() {
  const payload = { userAgent: navigator.userAgent, copiedAt: new Date().toISOString(), entries };
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    notice(`IME 診断ログ(${entries.length} 件)をコピーしました`);
  } catch (err) {
    console.error("[ime-diag] copy failed", err);
    notice("IME 診断ログのコピーに失敗しました(コンソール参照)");
  }
}

export function installImeDiag(): void {
  load();

  window.addEventListener("compositionstart", (e) => snapshot(e), true);
  window.addEventListener(
    "compositionupdate",
    () => {
      const entry = pendingUpdate;
      if (!entry) return;
      pendingUpdate = null;
      entry.afterFirstUpdate = measure();
      save();
    },
    true,
  );
  window.addEventListener("compositionend", (e) => push("compositionend", `len=${(e as CompositionEvent).data?.length ?? 0}`), true);

  window.addEventListener("focus", () => {
    lastWindowFocus = now();
    push("window-focus");
  });
  window.addEventListener("blur", () => push("window-blur"));
  document.addEventListener("visibilitychange", () => push("visibility", document.visibilityState));
  window.addEventListener("resize", () => push("resize", `${window.innerWidth}x${window.innerHeight}`));
  window.addEventListener("focusin", (e) => push("focusin", desc(e.target as Node)), true);
  window.addEventListener("focusout", (e) => push("focusout", `${desc(e.target as Node)} -> ${desc((e as FocusEvent).relatedTarget as Node | null)}`), true);
  window.addEventListener("pointerdown", (e) => push("pointerdown", desc(e.target as Node)), true);
  window.addEventListener(
    "keydown",
    (e) => {
      // 文字キーは内容を残さない(修飾キー・特殊キー・IME 処理中かどうかだけ)
      const special = e.key.length > 1 ? e.key : "char";
      const mods = `${e.ctrlKey ? "C" : ""}${e.altKey ? "A" : ""}${e.shiftKey ? "S" : ""}${e.metaKey ? "M" : ""}`;
      push("keydown", `${special}${mods ? `+${mods}` : ""}${e.isComposing ? " composing" : ""} code=${e.keyCode}`);
      if (e.ctrlKey && e.altKey && e.shiftKey && e.key.toLowerCase() === "i") {
        e.preventDefault();
        e.stopPropagation();
        void copy();
      }
    },
    true,
  );
  document.addEventListener("selectionchange", () => {
    const sel = document.getSelection();
    const active = document.activeElement;
    if (!sel || sel.rangeCount === 0) push("selection-empty");
    else if (active && sel.anchorNode && !active.contains(sel.anchorNode)) push("selection-outside-active", desc(sel.anchorNode));
  });
  try {
    new PerformanceObserver((list) => {
      for (const t of list.getEntries()) push("longtask", `${Math.round(t.duration)}ms`);
    }).observe({ type: "longtask", buffered: false });
  } catch {
    /* 非対応 */
  }
}
