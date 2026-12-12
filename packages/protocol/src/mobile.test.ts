import { describe, expect, it } from "vitest";
import {
  decodeMobileCode,
  mobileOrigin,
  negotiateMobileVersions,
  prepareMobilePairing,
} from "./mobile.js";

const code = {
  version: 1,
  endpoint: "https://192.168.0.42:4321",
  secret: "aa".repeat(32),
  pin: "bb".repeat(32),
};
const saved = { pin: code.pin, credential: "cc".repeat(32) };
describe("mobile pairing before network I/O", () => {
  it("identifies the outdated side before inspecting version-specific secrets", () => {
    expect(prepareMobilePairing({ version: 3 }, "phone", saved)).toEqual({ update: "phone" });
    expect(prepareMobilePairing({ version: 0 }, "phone", saved)).toEqual({ update: "desktop" });
  });
  it("keeps tunnel origins and direct endpoints in separate code versions", () => {
    const tunnel = { ...code, version: 2, endpoint: "https://books.example.com" };
    expect(decodeMobileCode(tunnel)).toEqual(tunnel);
    expect(prepareMobilePairing(tunnel, "phone", saved)).toMatchObject({
      body: { version: 2 },
      authorization: "Bearer " + saved.credential,
    });
    expect(decodeMobileCode({ ...tunnel, version: 1 })).toBeUndefined();
    for (const endpoint of [
      code.endpoint,
      "https://127.0.0.1",
      "https://localhost",
      "http://example.com",
      "https://user@example.com",
      "https://-host.example.com",
      "https://a..example.com",
      "https://Books.example.com",
      "https://example.com:443",
      "https://example.com/",
      "https://example.com?x",
      "https://example.com#x",
    ]) {
      expect(decodeMobileCode({ ...tunnel, endpoint })).toBeUndefined();
    }
  });
  it("encodes only a complete canonical HTTPS IP endpoint", () => {
    const endpoint = mobileOrigin({ address: "fd12::a", port: 4321 });
    expect(decodeMobileCode({ ...code, endpoint })).toEqual({
      ...code,
      endpoint: "https://[fd12::a]:4321",
    });
    for (const bad of [
      "http://192.168.0.42:4321",
      code.endpoint + "/",
      code.endpoint + "/?x",
      "https://user@192.168.0.42:4321",
      "https://example.com:4321",
      "https://192.168.0.42",
    ]) {
      expect(prepareMobilePairing({ ...code, endpoint: bad }, "phone", saved)).toBeUndefined();
    }
  });
  it("reuses proof for a changed endpoint only when the selected desktop pin matches", () => {
    expect(
      prepareMobilePairing({ ...code, endpoint: "https://10.0.0.2:4567" }, "phone", saved),
    ).toMatchObject({ authorization: "Bearer " + saved.credential });
    const fresh = prepareMobilePairing({ ...code, pin: "dd".repeat(32) }, "phone", saved);
    expect(fresh).not.toHaveProperty("authorization");
    expect(JSON.stringify(fresh)).not.toContain(saved.credential);
  });
  it("negotiates independent version ranges and identifies disjoint directions", () => {
    const host = { service: { min: 2, max: 4 }, bridge: { min: 2, max: 3 } };
    expect(
      negotiateMobileVersions({ service: { min: 1, max: 3 }, bridge: { min: 3, max: 5 } }, host),
    ).toEqual({ service: 3, bridge: 3 });
    expect(
      negotiateMobileVersions({ service: { min: 1, max: 1 }, bridge: { min: 3, max: 5 } }, host),
    ).toEqual({ update: "phone" });
    expect(
      negotiateMobileVersions({ service: { min: 5, max: 6 }, bridge: { min: 3, max: 5 } }, host),
    ).toEqual({ update: "desktop" });
    expect(
      negotiateMobileVersions({ service: { min: 1, max: 1 }, bridge: { min: 4, max: 5 } }, host),
    ).toEqual({ update: "both" });
  });
});
