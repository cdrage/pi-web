import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import ts from "typescript";

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const sourceFile = ts.createSourceFile("FileViewer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** The module's own top-level functions and constants of these names, as source text. */
function declarations(...names) {
  return names.map((name) => {
    const node = sourceFile.statements.find((statement) =>
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name,
      )),
    );
    assert.ok(node, `${name} is declared in the module`);
    return node.getText(sourceFile);
  }).join("\n");
}

test("lightweight source rows are skipped for highlighted, diff, and preview views", () => {
  // Execute the source-view calculations without mounting the file-fetching component.
  const file = ts.createSourceFile("FileViewer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const viewer = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "TextFileViewer");
  const calculations = viewer.body.statements.filter((node) =>
    ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) =>
      ["isBinary", "isDelimitedTable", "viewerContent", "sourceLines", "language", "isHtml", "isMarkdown", "hasPreview", "effectiveDisplayMode", "useLightweightSource", "lightweightSourceLines"].includes(declaration.name.getText(file)),
    ),
  ).map((node) => node.getText(file)).join("\n");
  const { outputText } = ts.transpileModule(`
    ${declarations("sourceLineClassName")}
    return (data, displayMode, hasGitDiff = false, isDiffOnly = false, wrapLines = false, filePath = "/tmp/file.txt", draft = null, targetLines = undefined) => {
      const isDelimitedTablePath = (path) => /\\.(csv|tsv)$/i.test(path);
      const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;
      const HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
      const FILE_LINE_NUMBER_STYLE = {};
      ${calculations}
      return lightweightSourceLines;
    };
  `, { compilerOptions: { jsx: ts.JsxEmit.React } });
  const render = new Function("React", "useMemo", outputText)(React, (calculate) => calculate());
  const large = { content: "line\n".repeat(1_000), language: "text" };

  assert.equal(render({ ...large, content: "line\n".repeat(999) }, "source"), null);
  assert.equal(render(large, "diff", true), null);
  assert.equal(render(large, "source", true, false, false, "/tmp/file.txt", { text: "draft" }), null);
  assert.equal(render(large, "source", true, true), null);
  for (const language of ["html", "markdown"]) {
    assert.equal(render({ ...large, language }, "preview"), null);
  }
  // A CSV/TSV table previews a loaded prefix too; markdown waits for the whole file.
  assert.equal(render({ ...large, truncated: true }, "preview", false, false, false, "/tmp/data.csv"), null);
  // A binary file has no Preview, whatever its extension (#1401).
  assert.equal(render({ ...large, binary: true }, "preview", false, false, false, "/tmp/data.csv").length, 1_001);
  assert.equal(render({ ...large, language: "html", binary: true }, "preview").length, 1_001);
  assert.equal(render({ ...large, language: "markdown", truncated: true }, "preview").length, 1_001);
  // A partly loaded HTML file previews too: the preview fetches it whole.
  assert.equal(render({ ...large, language: "html", truncated: true, size: 900 * 1024 }, "preview"), null);
  for (const mode of ["source", "diff", "preview"]) {
    const rows = render(large, mode);
    assert.equal(rows.length, 1_001, `${mode} must retain its source fallback`);
    assert.equal(rows[0].props["data-line-number"], 1);
    assert.equal(rows[0].props.children[1].props.children, "line");
  }
  assert.equal(render(large, "source", false, false, true)[0].props.children[1].props.style.whiteSpace, "pre-wrap");

  // A link's lines are marked, and only those.
  const marked = render({ ...large, content: "line\n".repeat(1_200) }, "source", false, false, false, "/tmp/file.txt", null, { start: 10, end: 12 })
    .filter((row) => row.props.className.includes("is-link-target"))
    .map((row) => row.props["data-line-number"]);
  assert.deepEqual(marked, [10, 11, 12]);
});

test("the diff view wraps when the viewer wraps, and the key reaches the diff", async () => {
  const [diffView, styles] = await Promise.all([
    readFile(new URL("./DiffReview.tsx", import.meta.url), "utf8"),
    readFile(new URL("./DiffReview.css", import.meta.url), "utf8"),
  ]);

  // The review component receives the viewer's choice and applies its wrap class.
  assert.match(source, /<DiffReview\b[^>]*wrapLines=\{wrapLines\}/);
  assert.match(diffView, /className=\{wrapLines \? "diff-review is-wrapped" : "diff-review"\}/);
  assert.match(styles, /\.diff-review\.is-wrapped \.diff-review-row,[^{]*\{ width: 100%; \}/);
  assert.match(styles, /\.diff-review\.is-wrapped \.diff-review-row code \{ flex: 1; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; \}/);

  // Without wrap, rows retain their width and the marker column stays fixed.
  assert.match(styles, /\.diff-review-row \{[^}]*width: max-content/);
  assert.match(styles, /\.diff-review-row code \{[^}]*white-space: pre/);
  assert.match(styles, /\.diff-review-prefix \{ flex: 0 0 20px/);

  // The wrap control is offered for the diff as well as the source, never for a
  // rendered preview (markdown, HTML, table), where there are no lines to wrap.
  assert.match(source, /\(effectiveDisplayMode === "source" \|\| effectiveDisplayMode === "diff"\) && !isBinary/);
});

test("a highlighted diff line keeps the row's line box, wrap and background", async () => {
  const diffView = await readFile(new URL("./DiffReview.tsx", import.meta.url), "utf8");
  const start = diffView.indexOf("const highlighted = useMemo(");
  assert.notEqual(start, -1);
  const statement = diffView.slice(start, diffView.indexOf("  const positions", start));
  const { outputText } = ts.transpileModule(`${statement}\nreturn highlighted;`, { compilerOptions: { jsx: ts.JsxEmit.React } });
  const render = new Function("React", "useMemo", "lines", "tokens", "isDark", "vs", "vscDarkPlus", outputText);
  const tokens = new Map([[0, [{ text: "const", classes: ["token", "keyword"] }]]]);

  // Inline tokens take only token colors, so theme wrapper styles cannot change row layout.
  for (const isDark of [false, true]) {
    const theme = { keyword: { color: "blue" }, 'pre[class*="language-"]': { backgroundColor: "white", border: "1px solid" } };
    const [[token]] = render(React, (calculate) => calculate(), [{ text: "const" }], tokens, isDark, theme, theme);
    assert.equal(token.type, "span");
    assert.equal(token.props.children, "const");
    assert.deepEqual(token.props.style, { color: "blue" });
  }

  assert.match(diffView, /<code>\{line\.text \? highlighted\[index\] : "\\u00a0"\}<\/code>/);
  assert.match(diffView, /const tokens = useMemo\(\(\) => highlightReviewLines\(/);
});

test("partly loaded HTML previews up to the HTML cap; partly loaded markdown does not", () => {
  const start = source.indexOf("  const hasPreview = ");
  const statement = source.slice(start, source.indexOf(";\n", start) + 1);
  const hasPreview = new Function("data", "isHtml", "isMarkdown", "isDelimitedTable", "HTML_PREVIEW_MAX_BYTES", `${statement}\nreturn hasPreview;`);
  const cap = 10 * 1024 * 1024;
  const partial = { truncated: true, size: 900 * 1024 };

  assert.equal(hasPreview(partial, true, false, false, cap), true);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, true, false, false, cap), false);
  assert.equal(hasPreview({ truncated: false, size: cap + 1 }, true, false, false, cap), true);
  assert.equal(hasPreview(partial, false, true, false, cap), false);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, false, false, true, cap), true);
});

test("the source gutter stays pinned only in highlighted views", () => {
  // Exercise both source views with their actual gutter styles.
  const file = ts.createSourceFile("FileViewer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const constants = (...names) => {
    const statements = names.map((name) => {
      const statement = file.statements.find((node) =>
        ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) =>
          ts.isIdentifier(declaration.name) && declaration.name.text === name,
        ),
      );
      assert.ok(statement, `${name} is declared in the module`);
      return statement.getText(file);
    });
    const { outputText } = ts.transpileModule(`${statements.join("\n")}\nreturn [${names.join(", ")}];`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    return new Function(outputText)();
  };
  const [codeStyle, gutterStyle, pinnedStyle] = constants("FILE_CODE_STYLE", "FILE_LINE_NUMBER_STYLE", "FILE_PINNED_LINE_NUMBER_STYLE");

  // Build the source views without mounting the file-fetching component, with
  // the real gutter styles in place.
  const calculations = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "TextFileViewer").body.statements.filter((node) =>
    ts.isVariableStatement(node) && node.declarationList.declarations.some((declaration) =>
      ["isBinary", "isDelimitedTable", "viewerContent", "sourceLines", "language", "isHtml", "isMarkdown", "hasPreview", "effectiveDisplayMode", "useLightweightSource", "lightweightSourceLines", "prismReady", "highlightedSource"].includes(declaration.name.getText(file)),
    ),
  ).map((node) => node.getText(file)).join("\n");
  const { outputText } = ts.transpileModule(`
    ${declarations("sourceLineClassName")}
    return (data, displayMode, hasGitDiff = false, isDiffOnly = false, wrapLines = false, filePath = "/tmp/file.txt", draft = null, targetLines = undefined) => {
      const isDelimitedTablePath = (path) => /\.(csv|tsv)$/i.test(path);
      const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;
      const HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
      const FILE_LINE_NUMBER_STYLE = gutterStyle;
      const FILE_PINNED_LINE_NUMBER_STYLE = pinnedStyle;
      // Stand-ins for what the highlighted element only passes on.
      const [usePrismLanguage, SyntaxHighlighter, SourceCodeRenderer, isDark, vs, fileViewerDarkTheme, FILE_CODE_STYLE] = [() => true, "pre", "span", false, {}, {}, {}];
      ${calculations}
      return { lightweightSourceLines, highlightedSource };
    };
  `, { compilerOptions: { jsx: ts.JsxEmit.React } });
  const render = new Function("React", "useMemo", "gutterStyle", "pinnedStyle", outputText)(React, (calculate) => calculate(), gutterStyle, pinnedStyle);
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
