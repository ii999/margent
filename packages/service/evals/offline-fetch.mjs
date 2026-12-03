// Preloaded only by the fixture check. The ripgrep guide's remote screenshot is part of the
// recorded import corpus. A missing recording must surface without contacting the original site.
import { readFile } from "node:fs/promises";

const directory = new URL("../corpus/markdown/ripgrep-guide.responses/", import.meta.url);
const records = JSON.parse(await readFile(new URL("responses.json", directory), "utf8"));
globalThis.fetch = async (input, options) => {
    const url = new Request(input, options).url;
    const recording = records.find((record) => record.url === url);
    if (!recording) throw new Error("The offline evaluation has no recording for " + url);
    const response = new Response(await readFile(new URL(recording.file, directory)), {
        status: recording.status,
        headers: { "Content-Type": recording.contentType },
    });
    Object.defineProperty(response, "url", { value: recording.finalUrl });
    return response;
};
