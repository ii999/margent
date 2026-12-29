// Network clients that keep a document, or an agent's answer, from making the service send
// requests to the reader's own computer and local network. An address such as
// http://192.168.1.1/restart in an untrusted document could otherwise operate a router or another
// program that trusts every caller on the network.
//
// The check applies to the address that a connection is opened to, so it covers a redirect and a
// host name that resolves to a local address, and the name is not resolved again after the check.

import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";

const LOCAL = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  LOCAL.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  LOCAL.addSubnet(network, prefix, "ipv6");

/**
 * Whether an IP address belongs to this computer or a local network. 198.18.0.0/15 does not count:
 * proxies such as Clash and Surge answer every name with an address of that range, so on a
 * computer that uses one it stands for the public internet.
 */
export function isLocalAddress(address: string): boolean {
  const [bare = address] = address.split("%");
  return LOCAL.check(bare, isIP(bare) === 6 ? "ipv6" : "ipv4");
}

/** The refusal to connect to this computer or its local network. */
export class LocalNetworkError extends Error {
  override readonly name = "LocalNetworkError";

  constructor() {
    super("the address leads to this computer or the local network");
  }
}

/**
 * A `fetch` that connects to public addresses only. With `openedByReader`, its first connection
 * goes to the address that the reader entered. When that one is local, the reader has opened a
 * page of their own network, and the later connections may be local as well.
 */
export function guardedFetch({
  openedByReader,
  isLocal = isLocalAddress,
}: {
  readonly openedByReader: boolean;
  readonly isLocal?: (address: string) => boolean;
}): typeof globalThis.fetch {
  let localAllowed: boolean | undefined = openedByReader ? undefined : false;
  /** The addresses of a host that a connection may go to. */
  const permitted = <T extends { readonly address: string }>(addresses: readonly T[]): T[] => {
    const open = addresses.filter(({ address }) => !isLocal(address));
    localAllowed ??= addresses.length > 0 && open.length === 0;
    return localAllowed ? [...addresses] : open;
  };
  const guardedLookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) {
        callback(error, "");
        return;
      }
      const allowed = permitted(addresses);
      const [first] = allowed;
      if (first === undefined) callback(new LocalNetworkError(), "");
      else if (options.all === true) callback(null, allowed);
      else callback(null, first.address, first.family);
    });
  };
  const connect = buildConnector({ lookup: guardedLookup, allowH2: false });
  const dispatcher = new Agent({
    connect: (options, callback) => {
      // A literal IP address is connected to without a lookup.
      const host = options.hostname.replace(/^\[|\]$/gu, "");
      if (isIP(host) !== 0 && permitted([{ address: host }]).length === 0)
        callback(new LocalNetworkError(), null);
      else connect(options, callback);
    },
  });
  // The dispatcher belongs to the installed undici, whose `fetch` has to use it. Its types repeat
  // the global ones under other names.
  return ((input: string, init?: object) =>
    undiciFetch(input, { ...init, dispatcher })) as unknown as typeof globalThis.fetch;
}

/** Fetches what an untrusted document or an agent's answer names, from public addresses only. */
export const publicFetch = guardedFetch({ openedByReader: false });

/** The client for one import of a web page that the reader entered the address of. */
export function openedPageFetch(): typeof globalThis.fetch {
  return guardedFetch({ openedByReader: true });
}
