import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importSource, type ImportInput } from "./index.js";
import { guardedFetch, isLocalAddress, LocalNetworkError, publicFetch } from "./public-fetch.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

let server: Server;
let port: number;
let folder: string;
/** The paths requested from the server on this computer. */
let requested: string[];

beforeEach(async () => {
  requested = [];
  server = createServer((request, response) => {
    requested.push(request.url ?? "");
    if (request.url === "/redirect") {
      response.writeHead(302, { location: `http://[::1]:${String(port)}/admin/reboot` }).end();
    } else if (request.url === "/page") {
      const text = "The minutes of the meeting record what was decided and by whom. ".repeat(20);
      response
        .writeHead(200, { "content-type": "text/html" })
        .end(
          `<html><body><article><h1>Minutes</h1><p>${text}</p><p><img src="/chart.png" alt="Chart"></p></article></body></html>`,
        );
    } else {
      response.writeHead(200, { "content-type": "image/png" }).end(PNG);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  port = (server.address() as { port: number }).port;
  folder = await mkdtemp(join(tmpdir(), "margent-public-fetch-"));
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true, force: true });
});

async function importWith(
  input: ImportInput,
  options: { ownWriting?: string[]; trusted?: boolean } = {},
) {
  const imported = await importSource(input, {
    versionId: "version001",
    importedAt: 1,
    ownWriting: [],
    ...options,
  });
  if (!imported.ok) throw new Error(JSON.stringify(imported.error));
  return imported.value;
}

async function noteWithImage(): Promise<string> {
  const note = join(folder, "note.md");
  await writeFile(
    note,
    `# Note\n\n![Status](http://127.0.0.1:${String(port)}/admin/reboot?now=1)\n`,
  );
  return note;
}

describe("addresses", () => {
  it.each([
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "224.0.0.251",
    "::1",
    "::",
    "fe80::1%en0",
    "fd12:3456::1",
    "::ffff:192.168.1.1",
  ])("count %s as local", (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    "93.184.215.14",
    "172.32.0.1",
    "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
    "::ffff:93.184.215.14",
    // Local proxies answer public names with addresses of this range.
    "198.18.0.7",
  ])("count %s as public", (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });
});

describe("a guarded fetch", () => {
  const refused = { cause: expect.any(LocalNetworkError) as unknown };

  it("sends nothing to this computer, by address or by name", async () => {
    await expect(publicFetch(`http://127.0.0.1:${String(port)}/`)).rejects.toMatchObject(refused);
    await expect(publicFetch(`http://localhost:${String(port)}/`)).rejects.toMatchObject(refused);
    expect(requested).toEqual([]);
  });

  it("does not follow a public page's redirect to a local address", async () => {
    // The test's server stands for a public one, and ::1 for this computer.
    const fetch = guardedFetch({ openedByReader: true, isLocal: (address) => address === "::1" });
    await expect(fetch(`http://127.0.0.1:${String(port)}/redirect`)).rejects.toMatchObject(refused);
    expect(requested).toEqual(["/redirect"]);
  });
});

describe("importing", () => {
  it("leaves out an untrusted document's image on this computer and says why", async () => {
    const imported = await importWith({ kind: "path", path: await noteWithImage() });
    expect(requested).toEqual([]);
    expect(imported.assets).toEqual([]);
    expect(imported.warnings).toEqual([
      expect.objectContaining({ kind: "imageOnLocalNetwork", document: "note.md" }),
    ]);
  });

  it.each([
    ["in a folder of the reader's own writing", () => ({ ownWriting: [folder] })],
    ["marked as the reader's own writing", () => ({ trusted: true })],
  ])("loads the local images of a document %s", async (_description, options) => {
    const imported = await importWith({ kind: "path", path: await noteWithImage() }, options());
    expect(requested).toEqual(["/admin/reboot?now=1"]);
    expect(imported.assets).toHaveLength(1);
  });

  it("loads a page of the local network that the reader opened, with its images", async () => {
    const url = `http://127.0.0.1:${String(port)}/page`;
    const imported = await importWith({ kind: "address", url });
    expect(requested).toEqual(["/page", "/chart.png"]);
    expect(imported.assets).toHaveLength(1);
  });
});
