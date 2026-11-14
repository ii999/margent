// Entry point of the service program that the native shell starts.
//
// The startup sequence: read the launch configuration from standard input, open the installation's
// data folder, take the library lock, open the library, listen on the loopback address at a port
// the operating system assigns, report that port on standard output, and serve until standard
// input closes or a termination signal arrives. When another service of this installation holds
// the library, the service reports that on standard output instead and exits.

import { createHandlers } from "./api.js";
import { announce, readLaunchConfig, REFUSED_EXIT_STATUS } from "./launch.js";
import { HybridClock } from "./library/clock.js";
import { FileStorage } from "./library/file-storage.js";
import { describeError } from "./diagnostics.js";
import { Installation } from "./library/installation.js";
import { Library } from "./library/library.js";
import { acquireLibraryLock } from "./library/lock.js";
import { startTransport } from "./transport.js";

function log(message: string): void {
  process.stderr.write(`[service] ${message}\n`);
}

async function run(): Promise<void> {
  const config = await readLaunchConfig(process.stdin);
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
  const library = new Library({ storage, installation, clock: new HybridClock() });
  const transport = await startTransport({
    secret: config.secret,
    webRoot: config.webRoot,
    ...(config.port === undefined ? {} : { port: config.port }),
    log,
    handlers: (broadcast) => createHandlers(library, installation, broadcast),
    asset: (sourceId, versionId, name) => library.asset(sourceId, versionId, name),
  });
  announce(process.stdout, { event: "listening", port: transport.port });
  log(`listening on 127.0.0.1:${String(transport.port)}`);

  let stopping = false;
  const stop = (cause: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    log(`shutting down: ${cause}`);
    transport
      .close()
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
