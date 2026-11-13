// Entry point of the service program that the native shell starts.
//
// The startup sequence: read the launch configuration from standard input,
// listen on the loopback address at a port the operating system assigns,
// report that port on standard output, and serve until standard input closes
// or a termination signal arrives.

import { announceListening, readLaunchConfig } from "./launch.js";
import { startTransport } from "./transport.js";

function log(message: string): void {
  process.stderr.write(`[service] ${message}\n`);
}

async function run(): Promise<void> {
  const config = await readLaunchConfig(process.stdin);
  const transport = await startTransport({ secret: config.secret, webRoot: config.webRoot, log });
  announceListening(process.stdout, transport.port);
  log(`listening on 127.0.0.1:${String(transport.port)}`);

  let stopping = false;
  const stop = (cause: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    log(`shutting down: ${cause}`);
    transport.close().then(
      () => process.exit(0),
      (error: unknown) => {
        log(`shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
      },
    );
  };

  // The shell holds the other end of standard input for as long as it wants
  // the service to run, so end-of-file is the request to shut down. It also
  // arrives when the shell exits without asking, which keeps the service from
  // outliving it.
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
  log(`could not start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
});
