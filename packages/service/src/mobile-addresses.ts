import { execFile } from "node:child_process";
import { networkInterfaces } from "node:os";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Restrict discovery to physical LAN interfaces. Windows supplies the private profile allowlist. */
export function automaticAddresses(windowsPrivate: readonly string[]): string[] {
  const addresses: string[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    if (process.platform === "darwin" && !/^en\d+$/u.test(name)) continue;
    for (const { address, internal } of entries ?? []) {
      if (internal || (process.platform === "win32" && !windowsPrivate.includes(address))) continue;
      if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|f[cd][0-9a-f]{2}:)/iu.test(address)) {
        addresses.push(address);
      }
    }
  }
  return addresses.sort((a, b) => Number(a.includes(":")) - Number(b.includes(":")));
}

/** How long the flags of unchanged addresses are taken to hold. */
const STABLE_FOR_MS = 60_000;

/**
 * The stable IPv6 addresses that `ifconfig` last reported, for the addresses it was asked about.
 * An enabled phone connection asks every two seconds, and each answer starts a process.
 */
let known:
  { readonly assigned: string; readonly until: number; readonly stable: string[] } | undefined;

async function stableOnMac(assigned: ReadonlySet<string>): Promise<string[]> {
  const key = [...assigned].sort().join(" ");
  const now = performance.now();
  if (known?.assigned === key && now < known.until) return known.stable;
  const { stdout } = await run("/sbin/ifconfig", ["-a"]);
  const lines = stdout.split("\n");
  const stable = lines
    .filter((line) => !/\b(?:temporary|deprecated|tentative|duplicated)\b/u.test(line))
    .flatMap((line) => /^\s*inet6\s+(\S+)/u.exec(line)?.[1] ?? []);
  // A tentative address becomes usable within seconds without another address being assigned.
  const settling = lines.some((line) => /\btentative\b/u.test(line));
  known = settling ? undefined : { assigned: key, until: now + STABLE_FOR_MS, stable };
  return stable;
}

/** Node exposes assigned addresses, but not the OS flags that distinguish a temporary IPv6 address. */
export async function mobileAddresses(
  stableWindowsIPv6: readonly string[] = [],
): Promise<string[]> {
  const interfaces = Object.values(networkInterfaces()).flat();
  const result = new Set<string>();
  const v6 = new Set<string>();
  for (const entry of interfaces) {
    if (!entry || entry.internal) continue;
    if (entry.family === "IPv4") result.add(entry.address);
    else if (/^(?:[23][0-9a-f]{3}|f[cd][0-9a-f]{2}):/iu.test(entry.address)) v6.add(entry.address);
  }
  if (v6.size) {
    let stable: string[] = [];
    if (process.platform === "darwin") {
      stable = await stableOnMac(v6);
    } else if (process.platform === "linux") {
      const lines = (await readFile("/proc/net/if_inet6", "utf8")).trim().split("\n");
      for (const line of lines) {
        const [hex, , , , flags] = line.trim().split(/\s+/u);
        if (!hex || !flags || (parseInt(flags, 16) & 0x6d) !== 0) continue;
        const expanded = hex.match(/.{4}/gu)?.join(":");
        if (expanded) stable.push(new URL(`http://[${expanded}]`).hostname.slice(1, -1));
      }
    } else if (process.platform === "win32") stable = [...stableWindowsIPv6];
    for (const address of stable) if (v6.has(address)) result.add(address);
  }
  return [...result].sort();
}
