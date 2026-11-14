// Descriptions of errors for the service log.
//
// The log holds no document text and no credentials. Messages of errors that the service composes
// itself name files and settings only, and are logged as they are. Any other error, such as one
// thrown by a parser that quotes its input, is logged by its name, code, and the place it was
// thrown, without its message.

/** An error whose message the service composes and which holds no document text. */
export class DiagnosticError extends Error {}

export function describeError(error: unknown): string {
  if (error instanceof DiagnosticError) {
    return error.message;
  }
  if (!(error instanceof Error)) {
    return `a thrown ${typeof error}`;
  }
  const details = error as { code?: unknown; syscall?: unknown };
  const frame = error.stack
    ?.split("\n")
    .find((line) => line.trimStart().startsWith("at "))
    ?.trim();
  return [
    error.name,
    typeof details.code === "string" ? details.code : undefined,
    typeof details.syscall === "string" ? details.syscall : undefined,
    frame,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
}
