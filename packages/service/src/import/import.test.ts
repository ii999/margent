import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { blockText } from "@margent/document";
import { outlineOf } from "@margent/protocol";
import { strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { tryFileSymlink } from "../testing/symlink.js";
import { extractCoverFromOriginal, importSource, type ImportOptions } from "./index.js";
import { buildKf8Fixture, buildMobi6Fixture } from "./testing/kindle-fixture.js";

const options: ImportOptions = {
  versionId: "v",
  importedAt: 0,
  ownWriting: [],
  fetch: () => Promise.reject(new Error("no network in this test")),
};

const CONTAINER = `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

const PACKAGE = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">test</dc:identifier><dc:title>A Test Book</dc:title><dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="f1" href="font.otf" media-type="font/otf"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`;

const CHAPTER = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head>
<body><h1>One</h1><p>The text of the book.</p></body></html>`;

function encryption(algorithm: string, uri: string): string {
  return `<?xml version="1.0"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="${algorithm}"/>
    <enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`;
}

async function writeEpub(extra: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "margent-epub-"));
  const file = path.join(folder, "book.epub");
  const entries: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(CONTAINER),
    "OEBPS/content.opf": strToU8(PACKAGE),
    "OEBPS/chapter.xhtml": strToU8(CHAPTER),
    "OEBPS/font.otf": new Uint8Array([0, 1, 2, 3]),
  };
  for (const [name, content] of Object.entries(extra)) {
    entries[name] = strToU8(content);
  }
  await writeFile(file, zipSync(entries));
  return file;
}

test.each(["navigation", "NCX"])(
  "EPUB %s uses linked chapter headings across file boundaries and retains nested sections and internal links",
  async (format) => {
    const nav = format === "navigation";
    const packageFile = PACKAGE.replace(
      "</manifest>",
      '<item id="next" href="next.xhtml" media-type="application/xhtml+xml"/>' +
        (nav
          ? '<item id="toc" href="toc.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
          : '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>') +
        "</manifest>",
    ).replace(
      '<spine><itemref idref="c1"/>',
      '<spine toc="toc"><itemref idref="c1"/><itemref idref="next"/>',
    );
    const entries = [
      ["chapter.xhtml#one", "First"],
      ["chapter.xhtml#two", "Second"],
      ["next.xhtml#three", "Third"],
    ] as const;
    const sub = nav
      ? '<ol><li><a href="chapter.xhtml#part">Part I</a></li></ol>'
      : '<navPoint><navLabel><text>Part I</text></navLabel><content src="chapter.xhtml#part"/></navPoint>';
    const links = entries
      .map(([href, title], i) =>
        nav
          ? `<li><a href="${href}">${title}</a>${i === 0 ? sub : ""}</li>`
          : `<navPoint><navLabel><text>${title}</text></navLabel><content src="${href}"/>${i === 0 ? sub : ""}</navPoint>`,
      )
      .join("");
    const file = await writeEpub({
      "OEBPS/content.opf": packageFile,
      "OEBPS/chapter.xhtml":
        '<html><body><h1 id="one">I</h1><h2 id="part">Part I</h2><p><a href="next.xhtml#three">Continue</a></p><h1 id="two">II</h1><p>Example.</p></body></html>',
      "OEBPS/next.xhtml":
        '<html><body><p>Conclusion.</p><h1 id="three">III</h1><p>Finale.</p></body></html>',
      ...(nav
        ? { "OEBPS/toc.xhtml": `<html><body><nav><ol>${links}</ol></nav></body></html>` }
        : { "OEBPS/toc.ncx": `<ncx><navMap>${links}</navMap></ncx>` }),
    });
    const result = await importSource({ kind: "path", path: file }, options);
    if (!result.ok) throw new Error("The EPUB did not import.");
    const { chapters } = result.value.version;
    expect(chapters.map((c) => c.title)).toEqual(["First", "Second", "Third"]);
    expect(
      chapters.map((c) =>
        c.blocks.map((block) =>
          block.type === "heading" || block.type === "paragraph" ? blockText(block) : block.type,
        ),
      ),
    ).toEqual([
      ["I", "Part I", "Continue"],
      ["II", "Example.", "Conclusion."],
      ["III", "Finale."],
    ]);
    expect(chapters[0]?.blocks.at(-1)).toMatchObject({
      content: [{ type: "link", target: { blockId: chapters[2]?.blocks[0]?.id } }],
    });
  },
);

describe("EPUB protection", () => {
  test("a file whose content is encrypted is refused, naming the reason", async () => {
    const file = await writeEpub({
      "META-INF/encryption.xml": encryption(
        "http://www.w3.org/2001/04/xmlenc#aes128-cbc",
        "OEBPS/chapter.xhtml",
      ),
    });
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "drmProtected",
        path: file,
        scheme: "encryption (http://www.w3.org/2001/04/xmlenc#aes128-cbc)",
      },
    });
  });

  test("Adobe Adept and Readium LCP are named", async () => {
    const adept = await writeEpub({
      "META-INF/rights.xml": '<adept:rights xmlns:adept="http://ns.adobe.com/adept"/>',
    });
    const lcp = await writeEpub({
      "META-INF/encryption.xml": encryption(
        "http://www.w3.org/2001/04/xmlenc#aes256-cbc",
        "OEBPS/chapter.xhtml",
      ),
      "META-INF/license.lcpl": "{}",
    });
    const adeptResult = await importSource({ kind: "path", path: adept }, options);
    const lcpResult = await importSource({ kind: "path", path: lcp }, options);
    expect(!adeptResult.ok && adeptResult.error).toMatchObject({
      kind: "drmProtected",
      scheme: "Adobe Adept",
    });
    expect(!lcpResult.ok && lcpResult.error).toMatchObject({
      kind: "drmProtected",
      scheme: "Readium LCP",
    });
  });

  test("font obfuscation alone does not count as encryption", async () => {
    const file = await writeEpub({
      "META-INF/encryption.xml": encryption("http://www.idpf.org/2008/embedding", "OEBPS/font.otf"),
    });
    const result = await importSource({ kind: "path", path: file }, options);
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.metadata.title).toBe("A Test Book");
  });
});

describe("trust level", () => {
  test("a source is untrusted unless it or its folder is marked as the reader's own writing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "margent-trust-"));
    const own = path.join(root, "notes");
    const other = path.join(root, "downloads");
    await mkdir(own);
    await mkdir(other);
    const ownFile = path.join(own, "essay.md");
    const otherFile = path.join(other, "article.md");
    await writeFile(ownFile, "# Essay\n\nMy own text.\n");
    await writeFile(otherFile, "# Article\n\nSomeone else's text.\n");

    const marked = { ...options, ownWriting: [own] };
    const inside = await importSource({ kind: "path", path: ownFile }, marked);
    const outside = await importSource({ kind: "path", path: otherFile }, marked);
    const folder = await importSource({ kind: "path", path: own }, marked);
    const fileMarked = await importSource(
      { kind: "path", path: otherFile },
      { ...options, ownWriting: [otherFile] },
    );
    expect(inside.ok && inside.value.trust).toBe("ownWriting");
    expect(folder.ok && folder.value.trust).toBe("ownWriting");
    expect(fileMarked.ok && fileMarked.value.trust).toBe("ownWriting");
    expect(outside.ok && outside.value.trust).toBe("untrusted");
  });

  test("a web page is untrusted", async () => {
    const page =
      "<html><head><title>Page</title></head><body><article><h1>Page</h1>" +
      "<p>A paragraph long enough for the reader mode to accept this page as an article. ".repeat(
        8,
      ) +
      "</p></article></body></html>";
    const result = await importSource(
      { kind: "address", url: "https://example.org/page" },
      {
        ...options,
        fetch: () =>
          Promise.resolve(new Response(page, { headers: { "content-type": "text/html" } })),
      },
    );
    expect(result.ok && result.value.trust).toBe("untrusted");
  });
});

describe("image assets", () => {
  test("an SVG image keeps no script, embedded HTML, or reference to another resource", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-svg-"));
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="track()">',
      "<style>@import url(https://example.org/a.css); rect { fill: url(https://example.org/p.svg#p) }</style>",
      "<script>track()</script>",
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">HTML</div></foreignObject>',
      '<defs><linearGradient id="g"/></defs>',
      '<rect fill="url(https://example.org/paint.svg#paint)" width="1" height="1"/>',
      '<rect style="fill: url(#g); stroke: url(https://example.org/s.svg#s)" width="1" height="1"/>',
      '<rect fill="\\75 rl(https://example.org/escaped.svg#e)" width="1" height="1"/>',
      '<circle fill="url(#g)" r="1"/>',
      '<circle fill=\'url("#g")\' r="2"/>',
      '<circle fill="url( #g )" r="3"/>',
      '<circle fill="url(\'data:image/png;base64,AAAA\')" r="4"/>',
      '<image xlink:href="https://example.org/pixel.png" width="1" height="1"/>',
      "</svg>",
    ].join("");
    await writeFile(path.join(folder, "figure.svg"), svg);
    const file = path.join(folder, "note.md");
    await writeFile(file, "# Note\n\n![A figure](figure.svg)\n");
    const result = await importSource({ kind: "path", path: file }, options);
    if (!result.ok) {
      expect.fail(JSON.stringify(result.error));
    }
    const text = new TextDecoder().decode(result.value.assets[0]?.bytes);
    expect(text).not.toMatch(/script|track|foreignObject|HTML|example\.org/u);
    for (const fill of [
      "url(#g)",
      "url(&#x22;#g&#x22;)",
      "url( #g )",
      "url('data:image/png;base64,AAAA')",
    ]) {
      expect(text).toContain(fill);
    }
  });

  test("an SVG image keeps a use element that refers to an element of the same image", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-svg-"));
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">',
      '<defs><circle id="dot" r="40"/></defs>',
      '<use href="#dot"/>',
      '<use xlink:href="#dot" x="10"/>',
      '<use href="other.svg#dot" x="20"/>',
      '<use href="data:image/svg+xml,%3Csvg%2F%3E#dot" x="30"/>',
      "</svg>",
    ].join("");
    await writeFile(path.join(folder, "figure.svg"), svg);
    const file = path.join(folder, "note.md");
    await writeFile(file, "# Note\n\n![A figure](figure.svg)\n");
    const result = await importSource({ kind: "path", path: file }, options);
    if (!result.ok) {
      expect.fail(JSON.stringify(result.error));
    }
    const text = new TextDecoder().decode(result.value.assets[0]?.bytes);
    expect(text).toContain('<use href="#dot"');
    expect(text).toContain('<use xlink:href="#dot" x="10"');
    expect(text).not.toMatch(/other\.svg|data:|x="20"|x="30"/u);
  });

  test("an image that cannot be loaded leaves its alternative text in the paragraph", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-image-"));
    const file = path.join(folder, "note.md");
    await writeFile(file, "Before ![the essential caption](not-present.png) after.\n");
    const result = await importSource({ kind: "path", path: file }, options);
    if (!result.ok) {
      expect.fail(JSON.stringify(result.error));
    }
    const blocks = result.value.version.chapters[0]?.blocks ?? [];
    expect(blocks).toEqual([
      {
        type: "paragraph",
        id: expect.any(String) as unknown,
        content: [{ type: "text", text: "Before the essential caption after." }],
      },
    ]);
    expect(result.value.warnings).toContainEqual(
      expect.objectContaining({ kind: "imageUnavailable", src: "not-present.png" }),
    );
  });
});

describe("inputs that are not imported", () => {
  test("an unsupported file names the supported inputs", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-input-"));
    const file = path.join(folder, "report.pdf");
    await writeFile(file, "%PDF-1.7");
    const result = await importSource({ kind: "path", path: file }, options);
    expect(!result.ok && result.error.kind).toBe("unsupportedInput");
  });

  test("an address that serves something other than a web page is refused", async () => {
    const result = await importSource(
      { kind: "address", url: "https://example.org/file.zip" },
      {
        ...options,
        fetch: () =>
          Promise.resolve(new Response("PK", { headers: { "content-type": "application/zip" } })),
      },
    );
    expect(result).toEqual({
      ok: false,
      error: {
        kind: "notWebPage",
        url: "https://example.org/file.zip",
        contentType: "application/zip",
      },
    });
  });
});

describe("the folder of a Markdown set", () => {
  test("settings and an index that lead outside the folder are not read", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "margent-contain-"));
    const set = path.join(parent, "set");
    const elsewhere = path.join(parent, "elsewhere");
    await mkdir(set);
    await mkdir(elsewhere);
    await writeFile(path.join(set, "index.md"), "# Home\n\nThe set's own page.\n");
    await writeFile(
      path.join(elsewhere, "secret.md"),
      "# Elsewhere\n\nText from another folder.\n",
    );

    await writeFile(path.join(set, "mkdocs.yml"), "docs_dir: ../elsewhere\n");
    expect(await importSource({ kind: "path", path: set }, options)).toEqual({
      ok: false,
      error: { kind: "outsideFolder", path: elsewhere, folder: set },
    });

    // An index that is a link to a file elsewhere is refused as well.
    await writeFile(path.join(set, "mkdocs.yml"), "docs_dir: .\n");
    await writeFile(path.join(elsewhere, "SUMMARY.md"), "- [Elsewhere](secret.md)\n");
    if (await tryFileSymlink(path.join(elsewhere, "SUMMARY.md"), path.join(set, "SUMMARY.md"))) {
      const linked = await importSource({ kind: "path", path: set }, options);
      expect(!linked.ok && linked.error.kind).toBe("outsideFolder");
    }
  });
});

describe("plain text", () => {
  test("Project Gutenberg's quotation and verse markers become a block quote and kept lines", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-text-"));
    const file = path.join(folder, "book.txt");
    await writeFile(
      file,
      [
        "His words are,",
        "",
        "/#",
        "     The like natural inducement hath brought men",
        "     to know their duty.",
        "#/",
        "",
        "/*[4]",
        "  Pulsatus rogat,",
        "  et pugnis concisus, adorat.",
        "*/",
        "",
        "/# A marker without its closing line",
        "stays prose.",
      ].join("\n"),
    );
    const result = await importSource({ kind: "path", path: file }, options);
    if (!result.ok) expect.fail(JSON.stringify(result.error));
    const blocks = result.value.version.chapters[0]?.blocks ?? [];
    expect(
      JSON.parse(
        JSON.stringify(blocks, (key, value: unknown) => (key === "id" ? undefined : value)),
      ),
    ).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "His words are," }] },
      {
        type: "blockQuote",
        blocks: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "The like natural inducement hath brought men to know their duty.",
              },
            ],
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "[4]" },
          { type: "lineBreak" },
          { type: "text", text: "Pulsatus rogat," },
          { type: "lineBreak" },
          { type: "text", text: "et pugnis concisus, adorat." },
        ],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: "/# A marker without its closing line stays prose." }],
      },
    ]);
  });
});

describe("Kindle protection and malformed inputs", () => {
  test("refuses DRM-protected AZW3 and MOBI files, naming the scheme", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-kindle-drm-"));
    const mobi = path.join(folder, "locked.mobi");
    const azw3 = path.join(folder, "locked.azw3");
    await writeFile(mobi, buildMobi6Fixture({ html: "<p>Locked</p>", encryptionType: 1 }));
    await writeFile(
      azw3,
      buildKf8Fixture({
        sections: [{ skeleton: "<html><body><p>Locked</p></body></html>" }],
        encryptionType: 2,
      }),
    );

    expect(await importSource({ kind: "path", path: mobi }, options)).toEqual({
      ok: false,
      error: { kind: "drmProtected", path: mobi, scheme: "Mobipocket DRM" },
    });
    expect(await importSource({ kind: "path", path: azw3 }, options)).toEqual({
      ok: false,
      error: { kind: "drmProtected", path: azw3, scheme: "Amazon Kindle DRM" },
    });
  });

  test("refuses KFX and truncated Kindle files with malformedKindle", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-kindle-bad-"));
    const kfx = path.join(folder, "book.azw3");
    const bad = path.join(folder, "broken.azw");
    await writeFile(kfx, new TextEncoder().encode("CONT\x00\x00\x00\x00"));
    await writeFile(bad, new Uint8Array([1, 2, 3, 4]));

    expect(await importSource({ kind: "path", path: kfx }, options)).toEqual({
      ok: false,
      error: { kind: "malformedKindle", path: kfx, reason: "KFX format is not supported" },
    });
    expect(await importSource({ kind: "path", path: bad }, options)).toEqual({
      ok: false,
      error: { kind: "malformedKindle", path: bad, reason: "the file is truncated" },
    });
  });
});

const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x60,
  0x00, 0x00, 0x00, 0x05, 0x00, 0x01, 0xa5, 0xf6, 0x45, 0x40, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
  0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function writeRawEpub(entries: Record<string, Uint8Array | string>): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "margent-epub-cover-"));
  const file = path.join(folder, "book.epub");
  const packed: Record<string, Uint8Array> = {
    mimetype: strToU8("application/epub+zip"),
    "META-INF/container.xml": strToU8(CONTAINER),
    "OEBPS/chapter.xhtml": strToU8(CHAPTER),
  };
  for (const [name, content] of Object.entries(entries)) {
    packed[name] = typeof content === "string" ? strToU8(content) : content;
  }
  await writeFile(file, zipSync(packed));
  return file;
}

describe("EPUB cover extraction", () => {
  test("extracts EPUB 3 cover-image, EPUB 2 meta cover, and guide XHTML cover", async () => {
    const epub3 = await writeRawEpub({
      "OEBPS/content.opf": `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">1</dc:identifier><dc:title>EPUB3</dc:title></metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="cov" href="images/front.png" media-type="image/png" properties="cover-image"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
      "OEBPS/images/front.png": TINY_PNG,
    });
    const r3 = await importSource({ kind: "path", path: epub3 }, options);
    expect(r3.ok).toBe(true);
    if (!r3.ok) return;
    expect(r3.value.metadata.cover).toMatch(/^[0-9a-f]{32}\.png$/u);
    expect(r3.value.assets.some((asset) => asset.name === r3.value.metadata.cover)).toBe(true);

    const epub2 = await writeRawEpub({
      "OEBPS/content.opf": `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">2</dc:identifier><dc:title>EPUB2</dc:title>
    <meta name="cover" content="cover-item"/>
  </metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-item" href="art/cover.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
      "OEBPS/art/cover.png": TINY_PNG,
    });
    const r2 = await importSource({ kind: "path", path: epub2 }, options);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.value.metadata.cover).toBe(r3.value.metadata.cover);

    const guideEpub = await writeRawEpub({
      "OEBPS/content.opf": `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">3</dc:identifier><dc:title>Guide</dc:title></metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="wrap" href="titlepage.xhtml" media-type="application/xhtml+xml"/>
    <item id="img1" href="front.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
  <guide><reference type="cover" title="Cover" href="titlepage.xhtml"/></guide>
</package>`,
      "OEBPS/titlepage.xhtml": `<html xmlns="http://www.w3.org/1999/xhtml"><body><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="front.png"/></svg></body></html>`,
      "OEBPS/front.png": TINY_PNG,
    });
    const rg = await importSource({ kind: "path", path: guideEpub }, options);
    expect(rg.ok).toBe(true);
    if (!rg.ok) return;
    expect(rg.value.metadata.cover).toBe(r3.value.metadata.cover);
    const guideOriginal = rg.value.originals[0];
    expect(guideOriginal).toBeDefined();
    if (guideOriginal !== undefined) {
      const extracted = extractCoverFromOriginal("epub", guideOriginal.bytes);
      expect(extracted?.name).toBe(rg.value.metadata.cover);
    }
  });

  test("inlines local archive raster references inside SVG covers before sanitization", async () => {
    const svgCover = `<?xml version="1.0" encoding="utf-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 150">
  <image width="100" height="150" xlink:href="jacket.png"/>
</svg>`;
    const epub = await writeRawEpub({
      "OEBPS/content.opf": `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">4</dc:identifier><dc:title>SVG Cover</dc:title></metadata>
  <manifest>
    <item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="cov" href="images/cover.svg" media-type="image/svg+xml" properties="cover-image"/>
    <item id="img" href="images/jacket.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
      "OEBPS/images/cover.svg": svgCover,
      "OEBPS/images/jacket.png": TINY_PNG,
    });
    const result = await importSource({ kind: "path", path: epub }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const coverName = result.value.metadata.cover;
    expect(coverName).toMatch(/^[0-9a-f]{32}\.svg$/u);
    const stored = result.value.assets.find((asset) => asset.name === coverName);
    expect(stored).toBeDefined();
    expect(new TextDecoder().decode(stored?.bytes)).toContain("data:image/png;base64,");
    const svgOriginal = result.value.originals[0];
    expect(svgOriginal).toBeDefined();
    if (svgOriginal !== undefined) {
      const legacy = extractCoverFromOriginal("epub", svgOriginal.bytes);
      expect(legacy?.name).toBe(coverName);
    }
  });
});

describe("Markdown folder chapter paths", () => {
  test("preserves relative POSIX paths on chapters and outlines for nested Markdown folders", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "margent-mdset-paths-"));
    await mkdir(path.join(folder, "guide", "api"), { recursive: true });
    await mkdir(path.join(folder, "config"), { recursive: true });
    await writeFile(path.join(folder, "README.md"), "# Welcome\n\nOverview text.\n");
    await writeFile(
      path.join(folder, "guide", "getting-started.md"),
      "# Getting Started\n\nStart here.\n",
    );
    await writeFile(path.join(folder, "guide", "api", "hmr.md"), "# HMR API\n\nHot updates.\n");
    await writeFile(path.join(folder, "config", "index.md"), "# Configuration\n\nSettings.\n");

    const result = await importSource({ kind: "path", path: folder }, options);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.metadata.kind).toBe("markdownSet");
    expect(result.value.version.chapters.map((chapter) => chapter.path)).toEqual([
      "README.md",
      "config/index.md",
      "guide/getting-started.md",
      "guide/api/hmr.md",
    ]);
    expect(result.value.version.chapters.map((chapter) => outlineOf(chapter).path)).toEqual([
      "README.md",
      "config/index.md",
      "guide/getting-started.md",
      "guide/api/hmr.md",
    ]);
  });
});
