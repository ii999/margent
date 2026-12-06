import { execFileSync } from "node:child_process";

if (process.platform === "darwin") {
    const npmExecPath = process.env.npm_execpath;
    const pnpmArgs = ["run", "build:sweep"];
    const [command, args] =
        npmExecPath !== undefined && /\.[cm]?js$/iu.test(npmExecPath)
            ? [process.execPath, [npmExecPath, ...pnpmArgs]]
            : [npmExecPath ?? "pnpm", pnpmArgs];
    execFileSync(command, args, { stdio: "inherit" });
}
