// Text that leaves a verification: diagnostics and the captured streams of a program.
//
// Both are bounded in length and never name the verification's temporary directory or the
// reader's home directory, whose absolute paths would otherwise appear in compiler messages and
// stack traces.

/** The longest diagnostic, and the longest captured stream, in characters. */
export const MAX_TEXT_CHARACTERS = 4_000;

/** Stands for the verification's temporary directory in diagnostics and output. */
export const TEMPORARY_DIRECTORY_PLACEHOLDER = "<tmp>";

const TRIMMED_MARKER = "\n[trimmed]";

/** Replaces absolute paths that must not leave the verification with short placeholders. */
export class PathScrubber {
  readonly #replacements: readonly (readonly [string | RegExp, string])[];

  /**
   * @param temporaryDirectory canonical path of the verification's temporary directory
   * @param home canonical path of the reader's home directory
   */
  constructor(temporaryDirectory: string, home: string) {
    const replacements: [string, string][] = [];
    for (const form of pathForms(temporaryDirectory)) {
      replacements.push([form, TEMPORARY_DIRECTORY_PLACEHOLDER]);
    }
    for (const form of pathForms(home)) {
      replacements.push([form, "~"]);
    }
    // Longer paths first, so that the temporary directory is not replaced as part of the home
    // directory when one lies inside the other.
    this.#replacements = replacements
      .sort((a, b) => b[0].length - a[0].length)
      .map(([path, placeholder]) => {
        // Compilers may change drive and directory casing in a diagnostic. Treat the
        // directory as a literal even when a Windows user name contains metacharacters.
        const match = /^(?:[a-z]:[\\/]|[\\/]{2})/iu.test(path)
          ? new RegExp(path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu")
          : path;
        return [match, placeholder];
      });
  }

  scrub(text: string): string {
    let result = text;
    for (const [path, placeholder] of this.#replacements) {
      result = result.replaceAll(path, placeholder);
    }
    return result;
  }
}

/** A canonical path and, for one under /private, the alias through /var, /tmp, or /etc. */
function pathForms(path: string): string[] {
  const forms = [path];
  if (path.includes("\\")) forms.push(path.replaceAll("\\", "/"), path.replaceAll("\\", "\\\\"));
  const alias = /^\/private(\/(?:var|tmp|etc)(?:\/.*)?)$/u.exec(path)?.[1];
  if (alias !== undefined) {
    forms.push(alias);
  }
  return forms;
}

/** Shortens a text to at most `MAX_TEXT_CHARACTERS` UTF-16 code units, marking the cut. */
export function trimText(text: string, limit: number = MAX_TEXT_CHARACTERS): string {
  if (text.length <= limit) {
    return text;
  }
  let head = text.slice(0, limit - TRIMMED_MARKER.length);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    head = head.slice(0, -1);
  }
  return `${head}${TRIMMED_MARKER}`;
}
