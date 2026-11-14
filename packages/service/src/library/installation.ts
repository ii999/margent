// The files of one service installation, kept outside the library folder.
//
// The data folder holds `writer.toml`, which names this installation as a writer of the library,
// and `settings.toml`, which holds the settings that describe this installation: the location of
// the library and the folders marked as the reader's own writing. Neither belongs in the library
// folder, which may be copied to or synchronized with another computer.

import { isAbsolute, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import type { Settings } from "@interleaf/protocol";
import { createFileExclusively, parseFailure, readTextIfExists, writeFileAtomic } from "./files.js";
import { ID_PATTERN, newId } from "./ids.js";
import { DiagnosticError } from "../diagnostics.js";

const WRITER_FILE = "writer.toml";
const SETTINGS_FILE = "settings.toml";
const DEFAULT_LIBRARY_FOLDER = "Library";

const WriterFile = Compile(Type.Object({ id: Type.String({ pattern: ID_PATTERN.source }) }));

const SettingsFile = Compile(
  Type.Object({
    library: Type.Optional(Type.String({ minLength: 1 })),
    ownWriting: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
  }),
);

export class InstallationError extends DiagnosticError {
  override readonly name = "InstallationError";
}

export class Installation {
  readonly writerId: string;
  readonly #dataFolder: string;
  #settings: Settings;
  /** The last queued settings write. Writes run one at a time so the file ends with the last. */
  #writes: Promise<unknown> = Promise.resolve();

  private constructor(dataFolder: string, writerId: string, settings: Settings) {
    this.#dataFolder = dataFolder;
    this.writerId = writerId;
    this.#settings = settings;
  }

  /** Reads the installation's files from `dataFolder`, creating the writer ID on first start. */
  static async open(dataFolder: string): Promise<Installation> {
    const writerId = await readOrCreateWriter(join(dataFolder, WRITER_FILE));
    const settings = await readSettings(dataFolder);
    return new Installation(dataFolder, writerId, settings);
  }

  get settings(): Settings {
    return this.#settings;
  }

  async setOwnWriting(ownWriting: readonly string[]): Promise<Settings> {
    const unique = [...new Set(ownWriting)];
    for (const path of unique) {
      if (!isAbsolute(path)) {
        throw new InstallationError(`A path marked as own writing must be absolute: ${path}`);
      }
    }
    const write = this.#writes.then(async () => {
      const settings = { ...this.#settings, ownWriting: unique };
      await writeFileAtomic(
        join(this.#dataFolder, SETTINGS_FILE),
        stringify({ library: settings.library, ownWriting: unique }),
      );
      this.#settings = settings;
      return settings;
    });
    // A failed write is reported to its own caller; the writes queued after it still run.
    this.#writes = write.catch(() => undefined);
    return write;
  }
}

/**
 * Reads the writer ID, or creates it on first start. Of several services that start together on
 * a new installation, one creates the file and the others read the ID it wrote.
 */
async function readOrCreateWriter(file: string): Promise<string> {
  let text = await readTextIfExists(file);
  if (text === undefined) {
    const id = newId();
    if (await createFileExclusively(file, stringify({ id }))) {
      return id;
    }
    text = (await readTextIfExists(file)) ?? "";
  }
  const value = parseToml(text, file);
  if (!WriterFile.Check(value)) {
    throw new InstallationError(`${file} does not hold a writer ID of ten letters and digits.`);
  }
  return value.id;
}

async function readSettings(dataFolder: string): Promise<Settings> {
  const file = join(dataFolder, SETTINGS_FILE);
  const text = await readTextIfExists(file);
  const value = text === undefined ? {} : parseToml(text, file);
  if (!SettingsFile.Check(value)) {
    throw new InstallationError(
      `${file} is not valid: \`library\` must be a path and \`ownWriting\` a list of paths.`,
    );
  }
  const library = value.library ?? join(dataFolder, DEFAULT_LIBRARY_FOLDER);
  if (!isAbsolute(library)) {
    throw new InstallationError(`The library location in ${file} must be an absolute path.`);
  }
  return { library, ownWriting: value.ownWriting ?? [] };
}

function parseToml(text: string, file: string): unknown {
  try {
    return parse(text);
  } catch (error) {
    throw new InstallationError(`${file} is not valid TOML (${parseFailure(error)}).`);
  }
}
