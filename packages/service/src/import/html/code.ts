/** Recognition of the programming language of a code listing from the markup around it. */

import { attr, tokens, type HtmlElement } from "./tree.js";

/** Class and attribute values that name no language. */
const NO_LANGUAGE = new Set([
  "none",
  "text",
  "plain",
  "plaintext",
  "txt",
  "nohighlight",
  "no-highlight",
  "notranslate",
  "default",
  "output",
]);

const PREFIXES = [
  "language-",
  "lang-",
  "highlight-source-",
  "highlight-",
  "mw-highlight-lang-",
  "brush-",
];

function fromClasses(classes: readonly string[]): string | undefined {
  for (let index = 0; index < classes.length; index++) {
    const name = classes[index] ?? "";
    // MDN: `class="brush: js notranslate"`.
    if (name === "brush:") {
      const next = classes[index + 1];
      if (next !== undefined) {
        return next;
      }
    }
    for (const prefix of PREFIXES) {
      if (name.startsWith(prefix) && name.length > prefix.length) {
        return name.slice(prefix.length);
      }
    }
  }
  // Pandoc: `class="sourceCode python"`.
  const sourceCode = classes.indexOf("sourceCode");
  if (sourceCode !== -1) {
    return classes.find((name, index) => index !== sourceCode && name !== "numberSource");
  }
  return undefined;
}

function fromElement(node: HtmlElement): string | undefined {
  return (
    attr(node, "data-lang") ??
    attr(node, "data-language") ??
    attr(node, "data-code-language") ??
    fromClasses(tokens(node, "class"))
  );
}

/**
 * The language of a `pre` element, read from the element, its `code` child, and up to three
 * wrapping ancestors, which is where Sphinx and MediaWiki put it.
 */
export function codeLanguage(
  pre: HtmlElement,
  ancestors: readonly HtmlElement[],
): string | undefined {
  const code = pre.children.find(
    (child): child is HtmlElement => child.type === "element" && child.tag === "code",
  );
  const candidates = [code, pre, ...ancestors.slice(-3).reverse()];
  for (const candidate of candidates) {
    if (candidate === undefined) {
      continue;
    }
    const value = fromElement(candidate);
    if (value !== undefined && value.trim() !== "") {
      // Fence attributes follow the language: `rust,editable`, `js{12-15}`, or `[file name]`.
      const language =
        value
          .trim()
          .toLowerCase()
          .split(/[\s,{[:]/u)[0] ?? "";
      return language === "" || NO_LANGUAGE.has(language) ? undefined : language;
    }
  }
  return undefined;
}
