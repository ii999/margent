// Version numbers are independent: a reader bridge may change without changing the service API.
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Settings } from "./settings.js";
import { SourceSummary, SourceOrigin } from "./library.js";

export const MOBILE_PAIR_VERSION = 1;
export const MOBILE_TUNNEL_VERSION = 2;
export const MOBILE_TUNNEL_PATH = "/mobile/tunnel";
export const MOBILE_CODE_TTL_MS = 120_000;
export const MOBILE_REVOKED_CLOSE = 4001;
export const MOBILE_PAIR_PATH = "/mobile/pair";
export const MOBILE_SESSION_PATH = "/mobile/session";
export const MOBILE_ADMIN_PATH = "/api/mobile";

const secret = Type.String({ pattern: "^[0-9a-f]{64}$" });
const version = Type.Integer({ minimum: 0, maximum: 65535 });
export const MobileVersions = Type.Object({
  service: Type.Object({ min: version, max: version }),
  bridge: Type.Object({ min: version, max: version }),
});
export type MobileVersions = Static<typeof MobileVersions>;
export const MOBILE_VERSIONS: MobileVersions = {
  service: { min: 1, max: 1 },
  bridge: { min: 1, max: 1 },
};

export const MobilePairCode = Type.Object({
  version,
  endpoint: Type.String(),
  pin: secret,
  secret,
});
export type MobilePairCode = Static<typeof MobilePairCode>;

export const MobileIncompatible = Type.Object({
  update: Type.Union([Type.Literal("phone"), Type.Literal("desktop"), Type.Literal("both")]),
});
export type MobileUpdate = Static<typeof MobileIncompatible>["update"];

/** Version 2 uses a canonical ASCII DNS origin on the default HTTPS port only. */
export function isMobilePublicOrigin(text: string): boolean {
  return (
    text.length <= 261 &&
    /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(text)
  );
}

/** Classify the version before reading fields or making a credential-bearing request. */
export function decodeMobileCode(
  input: unknown,
): MobilePairCode | { update: MobileUpdate } | undefined {
  if (
    typeof input !== "object" ||
    input === null ||
    !("version" in input) ||
    typeof input.version !== "number" ||
    !Number.isSafeInteger(input.version) ||
    input.version < 0
  )
    return undefined;
  if (input.version !== MOBILE_PAIR_VERSION && input.version !== MOBILE_TUNNEL_VERSION)
    return { update: input.version > MOBILE_TUNNEL_VERSION ? "phone" : "desktop" };
  if (!Check(MobilePairCode, input)) return undefined;
  if (input.version === MOBILE_TUNNEL_VERSION)
    return isMobilePublicOrigin(input.endpoint) ? input : undefined;
  try {
    const url = new URL(input.endpoint);
    if (
      url.protocol !== "https:" ||
      url.origin !== input.endpoint ||
      Number(url.port) < 1024 ||
      !/^(?:\d+\.\d+\.\d+\.\d+|\[[0-9a-f:]+\])$/u.test(url.hostname)
    )
      return undefined;
  } catch {
    return undefined;
  }
  return input;
}

export const MobilePairRequest = Type.Object(
  {
    version,
    name: Type.String({ minLength: 1, maxLength: 100, pattern: "^[^\\u0000-\\u001f\\u007f]+$" }),
    secret,
    versions: MobileVersions,
  },
  { additionalProperties: false },
);
export type MobilePairRequest = Static<typeof MobilePairRequest>;
const deviceId = Type.String({ pattern: "^[a-f0-9]{32}$" });
export const MobileEnrollment = Type.Object({ deviceId, credential: secret });
export type MobileEnrollment = Static<typeof MobileEnrollment>;
const selection = { service: version, bridge: version };
export const MobilePairResponse = Type.Object({ ...MobileEnrollment.properties, ...selection });
export const MobileSessionIncompatible = Type.Object({
  deviceId,
  ...MobileIncompatible.properties,
});
export const MobileSessionResponse = Type.Object({
  deviceId,
  ...selection,
  routes: Type.Optional(
    Type.Object({
      name: Type.String(),
      automatic: Type.Boolean(),
      local: Type.Optional(Type.String()),
      domain: Type.Optional(Type.String()),
    }),
  ),
});
export type MobileSession = Static<typeof MobileIncompatible> | { service: number; bridge: number };

/** Send only on pinned TLS. For a saved desktop at a new address, check its session there first. */
export function prepareMobilePairing(
  input: unknown,
  name: string,
  saved?: { pin: string; credential: string },
  versions = MOBILE_VERSIONS,
) {
  const qr = decodeMobileCode(input);
  if (!qr || "update" in qr) return qr;
  return {
    endpoint: qr.endpoint,
    pin: qr.pin,
    body: { version: qr.version, name, secret: qr.secret, versions } satisfies MobilePairRequest,
    ...(saved?.pin === qr.pin ? { authorization: "Bearer " + saved.credential } : {}),
  };
}
export function negotiateMobileVersions(
  phone: MobileVersions,
  host = MOBILE_VERSIONS,
): MobileSession {
  let phoneBehind = false,
    desktopBehind = false;
  for (const key of ["service", "bridge"] as const) {
    phoneBehind ||= phone[key].max < host[key].min;
    desktopBehind ||= phone[key].min > host[key].max;
  }
  if (phoneBehind && desktopBehind) return { update: "both" };
  if (phoneBehind) return { update: "phone" };
  if (desktopBehind) return { update: "desktop" };
  return {
    service: Math.min(host.service.max, phone.service.max),
    bridge: Math.min(host.bridge.max, phone.bridge.max),
  };
}
export const MobileEndpoint = Type.Object(
  {
    /** "auto" selects a LAN interface at runtime. Only resolved IPs appear in pairing codes. */
    address: Type.String({ minLength: 1, maxLength: 64 }),
    port: Type.Integer({ minimum: 1024, maximum: 65535 }),
    publicOrigin: Type.Optional(Type.String({ maxLength: 261 })),
  },
  { additionalProperties: false },
);
export type MobileEndpoint = Static<typeof MobileEndpoint>;
export function mobileOrigin({ address, port, publicOrigin }: MobileEndpoint): string {
  if (publicOrigin) return publicOrigin;
  return `https://${address.includes(":") ? "[" + address + "]" : address}:${String(port)}`;
}
export interface MobileDevice {
  id: string;
  name: string;
}
export interface MobileHostStatus {
  enabled: boolean;
  endpoint: MobileEndpoint | null;
  /** The LAN listener and the domain relay can be active independently. */
  localEndpoint?: MobileEndpoint;
  domainOnline?: boolean;
  online: boolean;
  pairingCodeActive: boolean;
  problem?: string;
  addresses: string[];
  devices: MobileDevice[];
}

/** Mobile wire representations retain the reader's normal route shapes, with no desktop directories. */
export const MobileSettings = Type.Pick(Settings, ["budget", "gate"]);
export type MobileSettings = Static<typeof MobileSettings>;
const fileName = Type.String({ minLength: 1, pattern: "^[^/\\\\]+$" });
export const MobileSourceSummary = Type.Object({
  ...SourceSummary.properties,
  origin: Type.Union([
    Type.Object({ kind: Type.Literal("path"), path: fileName }),
    SourceOrigin.anyOf[1],
  ]),
});
export type MobileSourceSummary = Static<typeof MobileSourceSummary>;
/** Import errors retain their discriminants. Path fields contain file names; reasons are safe to display. */
export type MobileImportError = import("./library.js").ImportError;
