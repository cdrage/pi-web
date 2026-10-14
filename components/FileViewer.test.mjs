import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

// The review stylesheet has no exports that these source tests need.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith("/DiffReview.css")) {
      return { format: "module", shortCircuit: true, source: "" };
    }
    return nextLoad(url, context);
  },
});

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { highlightedSourceView, lightweightSourceRows } = await jiti.import("./FileViewer.tsx");
const {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_PINNED_LINE_NUMBER_STYLE,
  fileHasPreview,
  fileSourceView,
} = await jiti.import("@/lib/file-viewer-source");
const { HTML_PREVIEW_MAX_BYTES } = await jiti.import("@/lib/file-types");

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");

/**
 * TextFileViewer's source views for a loaded file, without mounting the
 * file-fetching component: the lightweight rows (null when the file does not
 * take them) and the highlighted element.
 */
function render(data, displayMode, hasGitDiff = false, isDeletedDiff = false, wrapLines = false, filePath = "/tmp/file.txt", targetLines = undefined) {
  const sourceLines = data.content.split("\n");
  const { language, useLightweightSource } = fileSourceView({ data, filePath, displayMode, hasGitDiff, isDeletedDiff, lineCount: sourceLines.length });
  return {
    lightweightSourceLines: useLightweightSource ? lightweightSourceRows(sourceLines, targetLines, wrapLines) : null,
    highlightedSource: highlightedSourceView({ content: data.content, language, prismReady: true, isDark: false, wrapLines, targetLines }),
  };
}

test("lightweight source rows are skipped for highlighted, diff, and preview views", () => {
  // Execute the source-view calculations without mounting the file-fetching component.
  const rows = (...args) => render(...args).lightweightSourceLines;
  const large = { content: "line\n".repeat(1_000), language: "text" };

  assert.equal(rows({ ...large, content: "line\n".repeat(999) }, "source"), null);
  assert.equal(rows(large, "diff", true), null);
  assert.equal(rows(large, "source", true, true), null);
  for (const language of ["html", "markdown"]) {
    assert.equal(rows({ ...large, language }, "preview"), null);
  }
  // A CSV/TSV table previews a loaded prefix too; markdown waits for the whole file.
  assert.equal(rows({ ...large, truncated: true }, "preview", false, false, false, "/tmp/data.csv"), null);
  // A binary file has no Preview, whatever its extension (#1401).
  assert.equal(rows({ ...large, binary: true }, "preview", false, false, false, "/tmp/data.csv").length, 1_001);
  assert.equal(rows({ ...large, language: "html", binary: true }, "preview").length, 1_001);
  assert.equal(rows({ ...large, language: "markdown", truncated: true }, "preview").length, 1_001);
  // A partly loaded HTML file previews too: the preview fetches it whole.
  assert.equal(rows({ ...large, language: "html", truncated: true, size: 900 * 1024 }, "preview"), null);
  for (const mode of ["source", "diff", "preview"]) {
    const modeRows = rows(large, mode);
    assert.equal(modeRows.length, 1_001, `${mode} must retain its source fallback`);
    assert.equal(modeRows[0].props["data-line-number"], 1);
    assert.equal(modeRows[0].props.children[1].props.children, "line");
  }
  assert.equal(rows(large, "source", false, false, true)[0].props.children[1].props.style.whiteSpace, "pre-wrap");

  // A link's lines are marked, and only those.
  const marked = rows({ ...large, content: "line\n".repeat(1_200) }, "source", false, false, false, "/tmp/file.txt", { start: 10, end: 12 })
    .filter((row) => row.props.className.includes("is-link-target"))
    .map((row) => row.props["data-line-number"]);
  assert.deepEqual(marked, [10, 11, 12]);
});

test("partly loaded HTML previews up to the HTML cap; partly loaded markdown does not", () => {
  const hasPreview = (data, isHtml, isMarkdown, isDelimitedTable, cap) => {
    assert.equal(cap, HTML_PREVIEW_MAX_BYTES);
    return fileHasPreview(data, isHtml, isMarkdown, isDelimitedTable);
  };
  const cap = 10 * 1024 * 1024;
  const partial = { truncated: true, size: 900 * 1024 };

  assert.equal(hasPreview(partial, true, false, false, cap), true);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, true, false, false, cap), false);
  assert.equal(hasPreview({ truncated: false, size: cap + 1 }, true, false, false, cap), true);
  assert.equal(hasPreview(partial, false, true, false, cap), false);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, false, false, true, cap), true);
});

test("the source gutter stays pinned only in highlighted views", () => {
  const [codeStyle, gutterStyle, pinnedStyle] = [FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE, FILE_PINNED_LINE_NUMBER_STYLE];

  // Build the source views without mounting the file-fetching component, with
  // the real gutter styles in place.
  const { lightweightSourceLines: rows, highlightedSource } = render({ content: "line\n".repeat(1_000), language: "text" }, "source");
  const numberStyle = rows[0].props.children[0].props.style;
  // The pinned gutter is the same column, pinned to the left edge of the
  // viewer's `overflow: auto` content box above the tokens that slide behind it.
  for (const [key, value] of Object.entries(gutterStyle)) assert.equal(pinnedStyle[key], value, key);
  assert.equal(pinnedStyle.position, "sticky");
  assert.equal(pinnedStyle.left, 0);
  assert.ok(pinnedStyle.zIndex >= 1, "the pinned gutter must stack above the scrolling text");
  // Highlighted source views stay within SOURCE_HIGHLIGHT_MAX_LINES rows.
  assert.deepEqual(highlightedSource.props.lineNumberStyle, pinnedStyle);
  // The plain fallback has more rows than that by definition, and the browser
  // repositions every sticky cell on each scroll: its numbers stay unpinned.
  assert.equal(numberStyle, gutterStyle);
  assert.equal(numberStyle.position, undefined);

  // The gutter repeats the code line's height in px, so a code-font change
  // without it puts the numbers off the line boxes they belong to.
  assert.equal(parseFloat(numberStyle.lineHeight), Number((codeStyle.fontSize * codeStyle.lineHeight).toFixed(1)));
});

test("a link's chunks stop loading by themselves once one fails", () => {
  // Each failed chunk ends `loadingMore`, which re-runs the effect at the same
  // offset: without the error guard it asked hundreds of times a second.
  const effect = source.match(/\/\/ Load more by itself[\s\S]*?\}, \[[^\]]*\]\);/)?.[0];
  assert.ok(effect, "the auto-load effect is found");
  assert.match(effect, /if \([^)]*\berror\b[^)]*\) return;/);
  assert.match(effect, /\}, \[[^\]]*\berror\b[^\]]*\]\);$/);
});
