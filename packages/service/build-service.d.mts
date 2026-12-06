import type { LogLevel, Plugin } from "esbuild";

export function piVersionPlugin(): Plugin;
export function bundleService(options?: {
    readonly outfile?: string;
    readonly logLevel?: LogLevel;
}): Promise<void>;
