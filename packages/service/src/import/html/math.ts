/**
 * Recognition of mathematics in HTML and its conversion to TeX source.
 *
 * Mathematics reaches the importer in several encodings: MathML in EPUB chapters, MathML with a
 * TeX annotation from KaTeX and Wikipedia, MathJax's TeX scripts and containers, the TeX code
 * elements that the Markdown parser produces, and Wikipedia's fallback images whose alt text is
 * TeX. Each is reduced to its TeX source and to whether it is displayed on a line of its own.
 */

import { MathMLToLaTeX } from "mathml-to-latex";
import {
  attr,
  findElement,
  hasClass,
  textContent,
  toXml,
  tokens,
  type HtmlElement,
} from "./tree.js";

export interface MathContent {
  readonly tex: string;
  readonly display: boolean;
}

const TEX_ENCODINGS = new Set(["application/x-tex", "tex", "latex", "application/x-latex"]);

/** Removes the `{\displaystyle …}` or `{\textstyle …}` wrapper that Wikipedia puts around TeX. */
function unwrapStyle(tex: string): string {
  const match = /^\{\\(?:displaystyle|textstyle)\s*(.*)\}$/su.exec(tex.trim());
  return (match?.[1] ?? tex).trim();
}

function texOfMathElement(math: HtmlElement): string {
  const annotation = findElement(
    math,
    (node) =>
      node.tag === "annotation" && TEX_ENCODINGS.has((attr(node, "encoding") ?? "").toLowerCase()),
  );
  if (annotation !== undefined) {
    return unwrapStyle(textContent(annotation));
  }
  const alttext = attr(math, "alttext");
  if (alttext !== undefined && alttext.trim() !== "") {
    return unwrapStyle(alttext);
  }
  return MathMLToLaTeX.convert(toXml(math));
}

function mathDisplay(math: HtmlElement): boolean {
  return attr(math, "display") === "block" || attr(math, "mode") === "display";
}

/**
 * Returns the mathematics an element encodes, or `undefined` when it is not mathematics. The
 * caller replaces the whole element with the result.
 */
export function mathContent(node: HtmlElement): MathContent | undefined {
  if (node.tag === "math") {
    return { tex: texOfMathElement(node), display: mathDisplay(node) };
  }
  if (node.tag === "script") {
    const type = (attr(node, "type") ?? "").toLowerCase();
    if (type.startsWith("math/tex")) {
      return { tex: textContent(node).trim(), display: type.includes("mode=display") };
    }
    return undefined;
  }
  // The Markdown parser emits `code.language-math` with `math-inline` or `math-display`.
  if (node.tag === "code" && hasClass(node, "language-math")) {
    return { tex: textContent(node).trim(), display: hasClass(node, "math-display") };
  }
  if (node.tag === "pre") {
    const code = node.children.find((child) => child.type === "element" && child.tag === "code");
    if (
      code?.type === "element" &&
      hasClass(code, "language-math") &&
      node.children.every((child) => child === code || textContent(child).trim() === "")
    ) {
      return { tex: textContent(code).trim(), display: true };
    }
    return undefined;
  }
  // Wikipedia's stacked fractions draw the bar with CSS. The only slash is hidden
  // from sighted readers and would be dropped with the other screen-reader text.
  if (node.tag === "span" && hasClass(node, "tion")) {
    const [top, bar, bottom, extra] = node.children.filter(
      (part) => part.type === "element" || part.value.trim() !== "",
    );
    if (
      top?.type === "element" &&
      hasClass(top, "num") &&
      bar?.type === "element" &&
      hasClass(bar, "sr-only") &&
      textContent(bar).trim() === "/" &&
      bottom?.type === "element" &&
      hasClass(bottom, "den") &&
      extra === undefined
    ) {
      const numerator = textContent(top).trim();
      const denominator = textContent(bottom).trim();
      if (/^\d+$/u.test(numerator) && /^\d+$/u.test(denominator)) {
        return { tex: `\\frac{${numerator}}{${denominator}}`, display: false };
      }
    }
  }
  // Wikipedia: a wrapper holding hidden MathML and a fallback image whose alt text is TeX.
  if (hasClass(node, "mwe-math-element")) {
    const math = findElement(node, (child) => child.tag === "math");
    const image = findElement(node, (child) => child.tag === "img");
    const display =
      (image !== undefined && hasClass(image, "mwe-math-fallback-image-display")) ||
      (math !== undefined && mathDisplay(math));
    if (math !== undefined) {
      return { tex: texOfMathElement(math), display };
    }
    const alt = image === undefined ? undefined : attr(image, "alt");
    return alt === undefined ? undefined : { tex: unwrapStyle(alt), display };
  }
  if (
    node.tag === "img" &&
    tokens(node, "class").some((name) => name.startsWith("mwe-math-fallback-image"))
  ) {
    const alt = attr(node, "alt") ?? "";
    return { tex: unwrapStyle(alt), display: hasClass(node, "mwe-math-fallback-image-display") };
  }
  // KaTeX: MathML with a TeX annotation inside `.katex`, next to the visual rendering.
  if (hasClass(node, "katex") || hasClass(node, "katex-display")) {
    const math = findElement(node, (child) => child.tag === "math");
    if (math !== undefined) {
      return { tex: texOfMathElement(math), display: hasClass(node, "katex-display") };
    }
    return undefined;
  }
  // MathJax 3: a container with assistive MathML.
  if (node.tag === "mjx-container") {
    const math = findElement(node, (child) => child.tag === "math");
    if (math !== undefined) {
      return {
        tex: texOfMathElement(math),
        display: attr(node, "display") === "true" || mathDisplay(math),
      };
    }
    return undefined;
  }
  return undefined;
}
