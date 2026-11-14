/**
 * Network access for the import corpus: recorded once from the real sites, replayed in tests.
 *
 * A recording is a folder holding `responses.json`, which lists every response by the address
 * that was requested, and one file per response body. Replay serves exactly these responses and
 * fails for any other address, so a test also proves that an import requests nothing beyond
 * what was recorded.
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

interface RecordedResponse {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly finalUrl: string;
  readonly file: string;
}

const RESPONSES = "responses.json";

function bodyFileName(url: string, contentType: string): string {
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 16);
  const subtype =
    /^[a-z]+\/([a-z0-9.+-]+)/iu.exec(contentType)?.[1]?.replace(/\+xml$/u, "") ?? "bin";
  const extension = subtype === "jpeg" ? "jpg" : subtype === "x-icon" ? "ico" : subtype;
  return `${digest}.${extension}`;
}

function replayedResponse(recorded: RecordedResponse, body: Uint8Array): Response {
  const response = new Response(body.byteLength === 0 ? null : body, {
    status: recorded.status,
    headers: { "content-type": recorded.contentType, "content-length": String(body.byteLength) },
  });
  Object.defineProperty(response, "url", { value: recorded.finalUrl });
  return response;
}

/** A fetch that serves the responses of a recording and rejects every other address. */
export async function replayFetch(folder: string): Promise<typeof globalThis.fetch> {
  const responses = JSON.parse(
    await readFile(path.join(folder, RESPONSES), "utf8"),
  ) as RecordedResponse[];
  const byUrl = new Map(responses.map((response) => [response.url, response]));
  return async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const recorded = byUrl.get(url);
    if (recorded === undefined) {
      throw new Error(`Unrecorded network request for ${url}: ${folder} has no response for it.`);
    }
    return replayedResponse(
      recorded,
      new Uint8Array(await readFile(path.join(folder, recorded.file))),
    );
  };
}

export interface Recorder {
  readonly fetch: typeof globalThis.fetch;
  /** Writes every response fetched so far into the recording folder, if there were any. */
  save(): Promise<void>;
}

/** A fetch that passes requests to the network and keeps every response for `save`. */
export function recordingFetch(
  folder: string,
  network: typeof globalThis.fetch = globalThis.fetch,
): Recorder {
  const responses: { recorded: RecordedResponse; body: Uint8Array }[] = [];
  return {
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const response = await network(input, init);
      const body = new Uint8Array(await response.arrayBuffer());
      const contentType = response.headers.get("content-type") ?? "";
      const recorded: RecordedResponse = {
        url,
        status: response.status,
        contentType,
        finalUrl: response.url === "" ? url : response.url,
        file: bodyFileName(url, contentType),
      };
      responses.push({ recorded, body });
      return replayedResponse(recorded, body);
    },
    save: async () => {
      if (responses.length === 0) {
        return;
      }
      await mkdir(folder, { recursive: true });
      for (const { recorded, body } of responses) {
        await writeFile(path.join(folder, recorded.file), body);
      }
      const list = responses
        .map(({ recorded }) => recorded)
        .sort((a, b) => (a.url < b.url ? -1 : 1));
      await writeFile(path.join(folder, RESPONSES), `${JSON.stringify(list, null, 2)}\n`);
    },
  };
}
