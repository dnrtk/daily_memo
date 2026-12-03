// ドラッグ中に始まってしまった文字列選択を消す。
//
// 入力欄(CodeMirror の contenteditable など)にフォーカスがあるときは消さない。
// pointerdown を preventDefault しているドラッグではフォーカスが入力欄に残るため、
// ここで選択を消すと「フォーカスはあるがキャレットが無い」状態になる。
// その状態で日本語入力すると IME が位置を得られず、変換中の文字が画面左上に出る。
// (ドラッグ中は body.dragging の user-select: none で新しい選択は始まらない)
export function clearDragSelection(): void {
  const el = document.activeElement;
  if (
    el instanceof HTMLElement &&
    (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)
  ) {
    return;
  }
  window.getSelection()?.removeAllRanges();
}
