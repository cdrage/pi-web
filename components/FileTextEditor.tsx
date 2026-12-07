"use client";

import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { setFileDraftText, type FileDraft } from "@/lib/file-drafts";
import { detectIndentUnit, indentEdit, type TextareaEdit } from "@/lib/text-editor";

interface Props {
  filePath: string;
  draft: FileDraft;
  label: string;
  wrapLines: boolean;
  /** Focus the textarea once mounted: true when the user just chose Edit. */
  focusOnMount: boolean;
  focusLine?: number;
  onSave: () => void;
}

/**
 * Puts one replacement in through the browser's editing command, so the
 * textarea's own undo takes it back, and falls back to `setRangeText` where
 * the command is refused.
 */
function applyTextareaEdit(textarea: HTMLTextAreaElement, filePath: string, edit: TextareaEdit): void {
  textarea.setSelectionRange(edit.start, edit.end);
  const inserted = edit.text === ""
    ? document.execCommand("delete")
    : document.execCommand("insertText", false, edit.text);
  if (!inserted) {
    textarea.setRangeText(edit.text, edit.start, edit.end, "end");
    setFileDraftText(filePath, textarea.value);
  }
  textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}

function focusAtLine(textarea: HTMLTextAreaElement, line: number) {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const end = textarea.value.indexOf("\n", offset);
    if (end === -1) {
      break;
    }
    offset = end + 1;
  }

  textarea.setSelectionRange(offset, offset);
  if (offset === 0) {
    return;
  }

  // Measure the same wrapping without changing the visible text or its undo history.
  const measure = textarea.cloneNode() as HTMLTextAreaElement;
  Object.assign(measure.style, {
    position: "absolute",
    visibility: "hidden",
    width: `${textarea.clientWidth}px`,
    height: "0",
    paddingBlock: "0",
    overflow: "hidden",
  });
  measure.value = textarea.value.slice(0, offset) + " ";
  textarea.after(measure);
  textarea.scrollTop = measure.scrollHeight - textarea.clientHeight / 2;
  measure.remove();
}

/**
 * The file viewer's editor (ADR 0009): a plain textarea over the draft. It is
 * uncontrolled, so typing re-renders nothing; the draft's `revision` keys it
 * when the draft is replaced. Tab indents by the file's own unit until Esc
 * lets go of it, so keyboard users can still move on.
 */
export function FileTextEditor({ filePath, draft, label, wrapLines, focusOnMount, focusLine, onSave }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const tabReleasedRef = useRef(false);
  const indentUnit = useMemo(() => detectIndentUnit(draft.original), [draft.original]);

  useEffect(() => {
    if (!focusOnMount) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    focusAtLine(textarea, focusLine ?? 1);
  }, [focusLine, focusOnMount]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const textarea = event.currentTarget;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
      return;
    }
    if (event.key === "Escape") {
      // Never discards the draft; inside a textarea it never stops the agent either.
      tabReleasedRef.current = true;
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || tabReleasedRef.current) return;
    event.preventDefault();
    const edit = indentEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, indentUnit, event.shiftKey);
    if (edit) applyTextareaEdit(textarea, filePath, edit);
  };

  return (
    <textarea
      key={draft.revision}
      ref={textareaRef}
      className={wrapLines ? "file-text-editor is-wrapped" : "file-text-editor"}
      aria-label={label}
      defaultValue={draft.text}
      wrap={wrapLines ? "soft" : "off"}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      onFocus={() => { tabReleasedRef.current = false; }}
      onInput={(event) => setFileDraftText(filePath, event.currentTarget.value)}
      onKeyDown={handleKeyDown}
    />
  );
}
