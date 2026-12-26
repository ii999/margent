// The files of one service installation, kept outside the library folder.
//
// The data folder holds `writer.toml`, which names this installation as a writer of the library,
// and `settings.toml`, which holds the settings that describe this installation: the location of
// the library, the folders marked as the reader's own writing, the model the reader chose, the
// budget mode, and the checks of the gate. The installation also keeps the receipts of its pause
// and gloss reports here, and `measurement.toml`, the random ID that names it in exported
// measurements. These files stay outside the library folder, which may be synchronized.

import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parse, stringify } from "smol-toml";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import {
  DEFAULT_TOKEN_BUDGET_TIER,
  MemoryId,
  TokenBudgetTier,
  type BudgetSettings,
  type GateSettings,
  type Settings,
} from "@margent/protocol";
import {
  createFileExclusively,
  parseFailure,
  readTextIfExists,
  syncFolder,
  writeFileAtomic,
} from "./files.js";
import { ID_PATTERN, newId } from "./ids.js";
import { DiagnosticError } from "../diagnostics.js";

const WRITER_FILE = "writer.toml";
const MEASUREMENT_FILE = "measurement.toml";
const SETTINGS_FILE = "settings.toml";
/** The receipt files of the reports that history records once per ID, by kind of report. */
const RECEIPT_FILES = { pause: "pause-receipts.toml", gloss: "gloss-receipts.toml" } as const;
type ReceiptKind = keyof typeof RECEIPT_FILES;
const PAUSE_RECEIPT_LIMIT = 1_000;
const DEFAULT_LIBRARY_FOLDER = "Library";

const WriterFile = Compile(Type.Object({ id: Type.String({ pattern: ID_PATTERN.source }) }));
const MeasurementFile = Compile(Type.Object({ id: MemoryId }));
const ReceiptsFile = Compile(
  Type.Object(
    { ids: Type.Array(MemoryId, { maxItems: PAUSE_RECEIPT_LIMIT, uniqueItems: true }) },
    { additionalProperties: false },
  ),
);

const SettingsFile = Compile(
  Type.Object({
    library: Type.Optional(Type.String({ minLength: 1 })),
    ownWriting: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
    model: Type.Optional(
      Type.Object({ provider: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) }),
    ),
    proactive: Type.Optional(Type.Boolean()),
    budget: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("low")])),
    tokenBudget: Type.Optional(TokenBudgetTier),
    lowBudget: Type.Optional(
      Type.Object({
        importScan: Type.Optional(Type.Boolean()),
        rulesAhead: Type.Optional(Type.Boolean()),
        markers: Type.Optional(Type.Boolean()),
        prepared: Type.Optional(Type.Boolean()),
      }),
    ),
    gate: Type.Optional(
      Type.Object({ link: Type.Optional(Type.Boolean()), image: Type.Optional(Type.Boolean()) }),
    ),
  }),
);

/**
 * A new installation starts in the high-budget mode with the medium token budget tier, with the
 * calls of the low-budget mode switched off, and with every check of the gate on.
 */
const DEFAULT_BUDGET: BudgetSettings = {
  mode: "high",
  lowBudget: { importScan: false, rulesAhead: false },
  tokenBudget: DEFAULT_TOKEN_BUDGET_TIER,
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
  readonly #receipts: Record<ReceiptKind, Set<string>>;
  #writes: Promise<unknown> = Promise.resolve();

  private constructor(
    dataFolder: string,
    writerId: string,
    settings: Settings,
    model: ModelSetting | null,
    receipts: Record<ReceiptKind, Set<string>>,
  ) {
    this.#dataFolder = dataFolder;
    this.writerId = writerId;
    this.#settings = settings;
    this.#model = model;
    this.#receipts = receipts;
  }

  /** Reads the installation's files from `dataFolder`, creating the writer ID on first start. */
  static async open(dataFolder: string): Promise<Installation> {
    const writerId = await readOrCreateWriter(join(dataFolder, WRITER_FILE));
    const [{ settings, model }, pause, gloss] = await Promise.all([
      readSettings(dataFolder),
      readReceipts(join(dataFolder, RECEIPT_FILES.pause)),
      readReceipts(join(dataFolder, RECEIPT_FILES.gloss)),
      removePassageStartJournals(dataFolder, writerId),
    ]);
    return new Installation(dataFolder, writerId, settings, model, { pause, gloss });
  }

  get settings(): Settings {
    return this.#settings;
  }

  get readingSearchIndexPath(): string {
    return join(this.#dataFolder, "reading-search.sqlite");
  }

  /**
   * The random ID that names this installation in exported measurements, created on first use. It
   * serves nothing else, so an export cannot be linked to the library or its writer ID.
   */
  async measurementId(): Promise<string> {
    const file = join(this.#dataFolder, MEASUREMENT_FILE);
    let text = await readTextIfExists(file);
    if (text === undefined) {
      const id = randomUUID();
      if (await createFileExclusively(file, stringify({ id }))) return id;
      text = (await readTextIfExists(file)) ?? "";
    }
    const value = parseToml(text, file);
    if (!MeasurementFile.Check(value)) {
      throw new InstallationError(`${file} does not hold a measurement ID.`);
    }
    return value.id;
  }

  /** The model the reader chose for the agent, or null for the default. */
  get model(): ModelSetting | null {
    return this.#model;
  }

  /** Saves a receipt before history can record the pause. Returns false for a repeat report. */
  rememberPause(id: string): Promise<boolean> {
    return this.#remember("pause", id);
  }

  /**
   * Saves a receipt before history can record that the reader opened or passed a gloss. Returns
   * false for a repeat report.
   */
  rememberGlossReport(id: string): Promise<boolean> {
    return this.#remember("gloss", id);
  }

  #remember(kind: ReceiptKind, id: string): Promise<boolean> {
    return this.#serializeWrite(async () => {
      const receipts = this.#receipts[kind];
      if (receipts.has(id)) return false;
      const ids = [...receipts, id].slice(-PAUSE_RECEIPT_LIMIT);
      await writeFileAtomic(join(this.#dataFolder, RECEIPT_FILES[kind]), stringify({ ids }));
      // The receipt's rename must survive a crash before the report can reach the history log.
      await syncFolder(this.#dataFolder);
      this.#receipts[kind] = new Set(ids);
      return true;
    });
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

  async setMobileBudget(budget: BudgetSettings): Promise<Settings | undefined> {
    try {
      return await this.setBudget(budget, true);
    } catch (error) {
      if (error instanceof ScanPolicyChange) return undefined;
      throw error;
    }
  }

  async setBudget(budget: BudgetSettings, preserveScan = false): Promise<Settings> {
    await this.#write(() => {
      if (
        preserveScan &&
        this.scansImports &&
        budget.mode === "low" &&
        !budget.lowBudget.importScan
      )
        throw new ScanPolicyChange();
      const proactive = budget.proactive ?? this.#settings.budget.proactive;
      this.#settings = {
        ...this.#settings,
        budget: {
          mode: budget.mode,
          ...(proactive !== undefined && { proactive }),
          lowBudget: { ...this.#settings.budget.lowBudget, ...budget.lowBudget },
          tokenBudget:
            budget.tokenBudget ?? this.#settings.budget.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER,
        },
      };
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
    return this.#serializeWrite(async () => {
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
            ...(this.#settings.budget.proactive !== undefined && {
              proactive: this.#settings.budget.proactive,
            }),
            tokenBudget: this.#settings.budget.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER,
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
  }

  #serializeWrite<T>(work: () => Promise<T>): Promise<T> {
    const write = this.#writes.then(work);
    this.#writes = write.catch(() => undefined);
    return write;
  }
}

async function readReceipts(file: string): Promise<Set<string>> {
  const text = await readTextIfExists(file);
  if (text === undefined) return new Set();
  const value = parseToml(text, file);
  if (!ReceiptsFile.Check(value)) {
    throw new InstallationError(`${file} does not hold a valid list of report IDs.`);
  }
  return new Set(value.ids);
}

async function removePassageStartJournals(dataFolder: string, writerId: string): Promise<void> {
  const prefix = `passage-start-${writerId}-`;
  const files = await readdir(dataFolder, { withFileTypes: true });
  await Promise.all(
    files
      .filter(
        (file) => file.isFile() && file.name.startsWith(prefix) && file.name.endsWith(".toml"),
      )
      .map((file) => rm(join(dataFolder, file.name), { force: true })),
  );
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
      `${file} is not valid: \`library\` must be a path, \`ownWriting\` a list of paths, \`model\` a table with \`provider\` and \`id\`, \`budget\` "high" or "low", \`tokenBudget\` "low", "medium", "high", or "max", and \`lowBudget\` and \`gate\` tables of switches.`,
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
        ...(value.proactive !== undefined && { proactive: value.proactive }),
        lowBudget: { ...DEFAULT_BUDGET.lowBudget, ...value.lowBudget },
        tokenBudget: value.tokenBudget ?? DEFAULT_TOKEN_BUDGET_TIER,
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

class ScanPolicyChange extends Error {}
