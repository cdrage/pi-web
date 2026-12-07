import type { GrammarValue, TokenObject } from "prismjs";
import type { Refractor } from "refractor/core";

/** Add Svelte expressions to markup and use TypeScript inside script tags. */
export default function svelte(prism: Refractor) {
  const expression: TokenObject = {
    pattern: /\{(?:[^{}"'`]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\{(?:[^{}]|\{[^{}]*\})*\})*\}/,
    greedy: true,
    inside: {
      "block-keyword": {
        pattern: /(^\{[#:/*@])(?:if|else|each|as|await|then|catch|key|snippet|html|debug|const|render|attach)\b/,
        lookbehind: true,
        alias: "keyword",
      },
      "block-punctuation": { pattern: /^\{[#:/*@]?|\}$/, alias: "punctuation" },
      rest: prism.languages.typescript,
    },
  };

  const grammar = prism.languages.extend("markup", {});
  const tag = (grammar as Record<string, GrammarValue>).tag as TokenObject;
  tag.inside = { "svelte-expression": expression, ...tag.inside };
  prism.languages.svelte = grammar;

  // Match script bodies before markup splits their opening and closing tags.
  prism.languages.insertBefore("svelte", "tag", {
    script: {
      pattern: /(<script\b[^>]*>)[\s\S]*?(?=<\/script\s*>)/i,
      lookbehind: true,
      greedy: true,
      alias: "language-typescript",
      inside: prism.languages.typescript,
    },
    "svelte-expression": expression,
  });
}

svelte.displayName = "svelte";
