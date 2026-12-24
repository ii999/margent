// Entry point of the service program that the native shell starts.
//
// The startup sequence: read the launch configuration from standard input, open the installation's
// data folder, take the library lock, open the library and complete unfinished source removals,
// create the agent runtime, remove abandoned verification workspaces, listen on the loopback
// address at a port the operating system assigns, report that port and the offered model
// providers on standard output, and serve until standard input closes or a termination signal
// arrives. Model credentials arrive on standard input whenever the shell sends them. When another service of this installation holds
// the library, the service reports that on standard output instead and exits.

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentSettings } from "./agent/agent.js";
import { Credentials } from "./agent/credentials.js";
import { VoiceService } from "./voice/service.js";
import { Conversations } from "./agent/conversations.js";
import { Listings } from "./agent/listings.js";
import { Operations } from "./agent/operations.js";
import { PiRuntime } from "./agent/pi.js";
import { OFFERED_PROVIDERS } from "./agent/providers.js";
import { SubscriptionLogin } from "./agent/subscription-login.js";
import { subscriptionProviders } from "./agent/subscriptions.js";
import { afterVersion, createHandlers } from "./api.js";
import { Measurement } from "./measurement/measurement.js";
import { Versions } from "./versions.js";
import { Documents } from "./documents.js";
import { Gate } from "./gate/gate.js";
import { Scanner } from "./gate/scan.js";
import { announce, REFUSED_EXIT_STATUS, ShellChannel } from "./launch.js";
import { HybridClock } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { describeError } from "./diagnostics.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { acquireLibraryLock } from "./library/lock.js";
import { Rules } from "./rules/rules.js";
import { automaticAddresses, mobileAddresses } from "./mobile-addresses.js";
import { startTransport } from "./transport.js";
import { locateSandboxSweep, Verifier } from "./verify/index.js";

function log(message: string): void {
  process.stderr.write(`[service] ${message}\n`);
}

/**
 * The folder of the TypeScript compiler that the verifier runs: beside service.mjs in the
 * application bundle, or the workspace's installed package when the service runs from the
 * repository. Without one, TypeScript listings stay unverified and the log says why.
 */
function typeScriptCompiler(): string | undefined {
  const bundled = join(dirname(fileURLToPath(import.meta.url)), "typescript");
  if (existsSync(join(bundled, "package.json"))) return bundled;
  try {
    return dirname(createRequire(import.meta.url).resolve("typescript/package.json"));
  } catch {
    log("no TypeScript compiler was found beside the service or in the workspace");
    return undefined;
  }
}

async function run(): Promise<void> {
  const channel = new ShellChannel(process.stdin);
  const config = await channel.config;
  const plans = config.subscriptionDevice ? subscriptionProviders() : [];
  const login = config.subscriptionDevice
    ? new SubscriptionLogin(plans, config.subscriptionDevice, (event) => {
        process.stdout.write(JSON.stringify(event) + "\n");
      })
    : undefined;
  const credentials = new Credentials([...OFFERED_PROVIDERS, ...plans], login?.store);
  const installation = await Installation.open(config.dataFolder);
  const libraryFolder = installation.settings.library;

  const locked = await acquireLibraryLock(libraryFolder, installation.writerId);
  if (!locked.ok) {
    log(`refusing to run: process ${String(locked.refusal.pid)} holds ${locked.refusal.lockFile}`);
    announce(process.stdout, {
      event: "refused",
      reason: "libraryInUse",
      pid: locked.refusal.pid,
      library: libraryFolder,
    });
    process.exit(REFUSED_EXIT_STATUS);
  }
  const { lock } = locked;

  const storage = new FileStorage(libraryFolder, installation.writerId);
  await storage.initialize();
  const library = new Library({ storage, installation, clock: new HybridClock(), log });
  // A removal that a previous run left unfinished completes before any request is served.
  await library.reconcileRemovals();
  let onCatalogChange: () => void = () => undefined;
  const runtime = await PiRuntime.create({
    credentials,
    remoteCatalog: {
      cachePath: join(config.dataFolder, "model-catalog.json"),
      onChange: () => {
        onCatalogChange();
      },
      log,
    },
  });
  const agent = new AgentSettings({
    runtime,
    credentials,
    installation,
  });
  const compiler = typeScriptCompiler();
  const verifier = new Verifier({
    log,
    protectedFolders: [libraryFolder, config.dataFolder],
    sandboxSweep: locateSandboxSweep(import.meta.url),
    windowsSandbox:
      process.platform === "win32"
        ? join(dirname(fileURLToPath(import.meta.url)), "margent-verify.exe")
        : undefined,
    ...(compiler === undefined ? {} : { typeScriptCompiler: compiler }),
  });
  await verifier.removeAbandonedWorkspaces().catch((error: unknown) => {
    log(`abandoned verification workspaces were not removed: ${describeError(error)}`);
  });
  let operations: Operations | undefined;
  let conversations: Conversations | undefined;
  let voice: VoiceService | undefined;
  let scanner: Scanner | undefined;
  let rules: Rules | undefined;
  let versions: Versions | undefined;
  // The work after a new version waits for the shell's first credentials message, so that its
  // scan knows whether a model is available.
  let credentialsKnown = (): void => undefined;
  const credentialsReady = new Promise<void>((resolve) => {
    credentialsKnown = resolve;
  });
  let stableIPv6 = config.stableIPv6;
  let privateAddresses: string[] = [];
  const transport = await startTransport({
    secret: config.secret,
    mobile: {
      dataFolder: config.dataFolder,
      libraryFolder,
      ...(config.mobileIdentity ? { identity: config.mobileIdentity } : {}),
      ...(config.mobileKeychain
        ? { requestIdentity: () => channel.requestIdentity(process.stdout) }
        : {}),
      addresses: () => mobileAddresses(stableIPv6),
      automaticAddresses: () => automaticAddresses(privateAddresses),
      publish: (service) => {
        process.stdout.write(JSON.stringify({ event: "mobilePublication", ...service }) + "\n");
      },
    },
    webRoot: config.webRoot,
    ...(config.port === undefined ? {} : { port: config.port }),
    log,
    handlers: (broadcast, sendToWindow) => {
      const documents = new Documents(library, broadcast, log);
      const gate = new Gate({ library, documents, installation, runtime, log });
      const listings = new Listings({ documents, verifier, log });
      operations = new Operations({
        library,
        documents,
        runtime,
        settings: agent,
        credentials,
        gate,
        listings,
        broadcast,
        log,
      });
      conversations = new Conversations({
        library,
        documents,
        runtime,
        settings: agent,
        credentials,
        gate,
        operations,
        listings,
        broadcast,
        sendToWindow,
        log,
      });
      voice = new VoiceService({ library, documents, credentials, agent, conversations, log });
      const scannerPart = new Scanner({
        library,
        installation,
        runtime,
        settings: agent,
        broadcast,
        log,
      });
      scanner = scannerPart;
      const ruleParts = new Rules({
        library,
        documents,
        runtime,
        settings: agent,
        credentials,
        installation,
        gate,
        operations,
        listings,
        broadcast,
        log,
      });
      rules = ruleParts;
      onCatalogChange = () => {
        broadcast({ type: "agentChanged" });
        ruleParts.wake();
      };
      credentials.onChange(() => {
        broadcast({ type: "agentChanged" });
        ruleParts.wake();
      });
      versions = new Versions({
        library,
        documents,
        broadcast,
        log,
        afterUpdate: (sourceId, versionId) =>
          afterVersion(sourceId, versionId, scannerPart, ruleParts),
        ready: credentialsReady,
        exclusive: (sourceId, work) => ruleParts.exclusive(sourceId, work),
      });
      return createHandlers({
        voice,
        versions,
        measurement: new Measurement({
          library,
          installation,
          log,
          ...(config.version === undefined ? {} : { application: config.version }),
        }),
        log,
        library,
        installation,
        documents,
        agent,
        operations,
        conversations,
        scanner,
        rules: ruleParts,
        broadcast,
      });
    },
    asset: async (sourceId, versionId, name) =>
      (await library.asset(sourceId, versionId, name)) ??
      (library.isSourceRemoved(sourceId) ? "sourceRemoved" : undefined),
    fetched: async (sourceId, writer, name) =>
      (await library.fetched(sourceId, writer, name)) ??
      (library.isSourceRemoved(sourceId) ? "sourceRemoved" : undefined),
  });
  channel.listen(
    (message) => {
      if (message.type === "subscription") {
        login?.receive(message);
        return;
      }
      if (message.type === "networkAddresses") {
        stableIPv6 = message.stableIPv6;
        privateAddresses = message.privateAddresses ?? [];
        return;
      }
      if (message.type !== "credentials") return;
      const invalid = credentials.replace({
        keys: message.credentials,
        agreed: message.agreed,
        endpoints: message.endpoints,
        refused: message.refused,
      });
      for (const id of invalid) {
        login?.status(id, true);
        log("An unreadable subscription requires sign-in again.");
      }
      log(
        `credentials received for ${String(credentials.providers().length)} providers and ${String(credentials.endpoints().length)} endpoints`,
      );
      for (const refused of message.refused) log(`left out an endpoint: ${refused.reason}`);
      credentialsKnown();
    },
    (error) => {
      log(`ignored a message from the shell: ${error.message}`);
    },
  );
  announce(process.stdout, {
    event: "listening",
    port: transport.port,
    providers: agent.providers(),
  });
  log(`listening on 127.0.0.1:${String(transport.port)}`);
  versions?.start().catch((error: unknown) => {
    log(`the origins of the library's sources were not checked: ${describeError(error)}`);
  });

  let stopping = false;
  const stop = (cause: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    login?.close();
    log(`shutting down: ${cause}`);
    voice?.stop();
    runtime.dispose();
    operations?.cancelAll();
    conversations?.cancelAll();
    scanner?.cancelAll();
    rules?.cancelAll();
    // Before the windows' connections close, so that the readiness of their sessions is recorded.
    rules?.closeAllSessions();
    versions?.stop();
    transport
      .close()
      .then(() => conversations?.settled())
      .then(() => voice?.settled())
      .then(() => library.measurementsWritten())
      .then(() => lock.release())
      .then(
        () => process.exit(0),
        (error: unknown) => {
          log(`shutdown failed: ${describeError(error)}`);
          process.exit(1);
        },
      );
  };

  // The shell holds the other end of standard input for as long as it wants the service to run,
  // so end-of-file is the request to shut down. It also arrives when the shell exits without
  // asking, which keeps the service from outliving it.
  process.stdin.on("end", () => {
    stop("standard input closed");
  });
  process.stdin.resume();
  if (process.stdin.readableEnded) {
    stop("standard input closed");
  }
  process.on("SIGTERM", () => {
    stop("SIGTERM");
  });
  process.on("SIGINT", () => {
    stop("SIGINT");
  });
}

run().catch((error: unknown) => {
  log(`could not start: ${describeError(error)}`);
  process.exit(2);
});
