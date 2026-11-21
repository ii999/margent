// The files of one service installation, kept outside the library folder.
//
// The data folder holds `writer.toml`, which names this installation as a writer of the library,
// and `settings.toml`, which holds the settings that describe this installation: the location of
// the library, the folders marked as the reader's own writing, the model the reader chose, the
// budget mode, and the checks of the gate. The passage start journal is local to this installation
// as well. These files stay outside the library folder, which may be synchronized.

import { open, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import type { BudgetSettings, GateSettings, Settings } from "@interleaf/protocol";
import { createFileExclusively, parseFailure, readTextIfExists, writeFileAtomic } from "./files.js";
import { ID_PATTERN, newId } from "./ids.js";
import { DiagnosticError } from "../diagnostics.js";

const WRITER_FILE = "writer.toml";
const SETTINGS_FILE = "settings.toml";
const DEFAULT_LIBRARY_FOLDER = "Library";

const WriterFile = Compile(Type.Object({ id: Type.String({ pattern: ID_PATTERN.source }) }));
const PassageStartFile = Compile(
  Type.Object({ state: Type.Union([Type.Literal("starting"), Type.Literal("confirming")]) }),
);

const SettingsFile = Compile(
  Type.Object({
    library: Type.Optional(Type.String({ minLength: 1 })),
    ownWriting: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    model: Type.Optional(
      Type.Object({ provider: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) }),
    ),
    budget: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("low")])),
    lowBudget: Type.Optional(
      Type.Object({
        importScan: Type.Optional(Type.Boolean()),
        rulesAhead: Type.Optional(Type.Boolean()),
      }),
    ),
    gate: Type.Optional(
      Type.Object({ link: Type.Optional(Type.Boolean()), image: Type.Optional(Type.Boolean()) }),
    ),
  }),
);

/**
 * A new installation starts in the high-budget mode, with the calls of the low-budget mode
 * switched off, and with every check of the gate on.
 */
const DEFAULT_BUDGET: BudgetSettings = {
  mode: "high",
  lowBudget: { importScan: false, rulesAhead: false },
};
const DEFAULT_GATE: GateSettings = { link: true, image: true };

/** A model of a provider, as the reader chose it. */
export interface ModelSetting {
  readonly provider: string;
  readonly id: string;
}

export class InstallationError extends DiagnosticError {
  override readonly name = "InstallationError";
}

export class Installation {
  readonly writerId: string;
  readonly #dataFolder: string;
  #settings: Settings;
  #model: ModelSetting | null;
  /** The last queued settings write. Writes run one at a time so the file ends with the last. */
  #writes: Promise<unknown> = Promise.resolve();

  private constructor(
    dataFolder: string,
    writerId: string,
    settings: Settings,
    model: ModelSetting | null,
  ) {
    this.#dataFolder = dataFolder;
    this.writerId = writerId;
    this.#settings = settings;
    this.#model = model;
  }

  /** Reads the installation's files from `dataFolder`, creating the writer ID on first start. */
  static async open(dataFolder: string): Promise<Installation> {
    const writerId = await readOrCreateWriter(join(dataFolder, WRITER_FILE));
    const { settings, model } = await readSettings(dataFolder);
    return new Installation(dataFolder, writerId, settings, model);
  }

  get settings(): Settings {
    return this.#settings;
  }

  /** The model the reader chose for the agent, or null for the default. */
  get model(): ModelSetting | null {
    return this.#model;
  }

  async passageStart(sourceId: string, id: string): Promise<"starting" | "confirming" | undefined> {
    const file = this.#passageStartFile(sourceId, id);
    const text = await readTextIfExists(file);
    if (text === undefined) return;
    const value = parseToml(text, file);
    if (!PassageStartFile.Check(value)) {
      throw new InstallationError(`${file} does not hold a valid passage start state.`);
    }
    return value.state;
  }

  async setPassageStart(
    sourceId: string,
    id: string,
    state: "starting" | "confirming" | null,
  ): Promise<void> {
    const file = this.#passageStartFile(sourceId, id);
    if (state === null) {
      await rm(file, { force: true });
      return;
    }
    await writeFileAtomic(file, stringify({ state }));
    // The journal state must survive a crash before the library can publish the next record.
    const folder = await open(this.#dataFolder, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }

  #passageStartFile(sourceId: string, id: string): string {
    return join(this.#dataFolder, `passage-start-${this.writerId}-${sourceId}-${id}.toml`);
  }

  async setOwnWriting(ownWriting: readonly string[]): Promise<Settings> {
    const unique = [...new Set(ownWriting)];
    for (const path of unique) {
      if (!isAbsolute(path)) {
        throw new InstallationError(`A path marked as own writing must be absolute: ${path}`);
      }
    }
    return this.#write(() => {
      this.#settings = { ...this.#settings, ownWriting: unique };
    }).then(() => this.#settings);
  }

  async setModel(model: ModelSetting | null): Promise<void> {
    await this.#write(() => {
      this.#model = model;
    });
  }

  async setBudget(budget: BudgetSettings): Promise<Settings> {
    await this.#write(() => {
      this.#settings = { ...this.#settings, budget };
    });
    return this.#settings;
  }

  async setGate(gate: GateSettings): Promise<Settings> {
    await this.#write(() => {
      this.#settings = { ...this.#settings, gate };
    });
    return this.#settings;
  }

  /** Whether the import scan runs for a source imported now, under the budget mode. */
  get scansImports(): boolean {
    const { budget } = this.#settings;
    return budget.mode === "high" || budget.lowBudget.importScan;
  }

  /**
   * Applies `change` and writes the settings file. Writes run one at a time, so the file ends with
   * the last change; a failed write is reported to its own caller, and the writes queued after it
   * still run.
   */
  #write(change: () => void): Promise<void> {
    const write = this.#writes.then(async () => {
      const previous = { settings: this.#settings, model: this.#model };
      change();
      try {
        await writeFileAtomic(
          join(this.#dataFolder, SETTINGS_FILE),
          stringify({
            library: this.#settings.library,
            ownWriting: [...this.#settings.ownWriting],
            ...(this.#model === null ? {} : { model: { ...this.#model } }),
            budget: this.#settings.budget.mode,
            lowBudget: { ...this.#settings.budget.lowBudget },
            gate: { ...this.#settings.gate },
          }),
        );
      } catch (error) {
        this.#settings = previous.settings;
        this.#model = previous.model;
        throw error;
      }
    });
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

async function readSettings(
  dataFolder: string,
): Promise<{ settings: Settings; model: ModelSetting | null }> {
  const file = join(dataFolder, SETTINGS_FILE);
  const text = await readTextIfExists(file);
  const value = text === undefined ? {} : parseToml(text, file);
  if (!SettingsFile.Check(value)) {
    throw new InstallationError(
      `${file} is not valid: \`library\` must be a path, \`ownWriting\` a list of paths, \`model\` a table with \`provider\` and \`id\`, \`budget\` "high" or "low", and \`lowBudget\` and \`gate\` tables of switches.`,
    );
  }
  const library = value.library ?? join(dataFolder, DEFAULT_LIBRARY_FOLDER);
  if (!isAbsolute(library)) {
    throw new InstallationError(`The library location in ${file} must be an absolute path.`);
  }
  return {
    settings: {
      library,
      ownWriting: value.ownWriting ?? [],
      budget: {
        mode: value.budget ?? DEFAULT_BUDGET.mode,
        lowBudget: { ...DEFAULT_BUDGET.lowBudget, ...value.lowBudget },
      },
      gate: { ...DEFAULT_GATE, ...value.gate },
    },
    model: value.model ?? null,
  };
}

function parseToml(text: string, file: string): unknown {
  try {
    return parse(text);
  } catch (error) {
    throw new InstallationError(`${file} is not valid TOML (${parseFailure(error)}).`);
  }
}
