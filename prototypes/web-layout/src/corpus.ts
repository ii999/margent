/**
 * Paragraphs used to compare Pretext's predicted heights with WebKit's layout.
 * Plain paragraphs are measured with `prepare()`; mixed paragraphs contain inline
 * code in a monospace font and are measured with Pretext's rich-inline API.
 */

export type CorpusKind = "english" | "chinese" | "mixed";

export interface CorpusRun {
  readonly text: string;
  readonly code?: true;
}

export interface CorpusParagraph {
  readonly id: string;
  readonly kind: CorpusKind;
  readonly runs: readonly CorpusRun[];
}

function plain(id: string, kind: CorpusKind, text: string): CorpusParagraph {
  return { id, kind, runs: [{ text }] };
}

export const corpus: readonly CorpusParagraph[] = [
  plain(
    "en-1",
    "english",
    "The station had been closed for eleven years when Mara first walked through it. Dust lay on the ticket counters in a layer so even that it looked deliberate, like felt laid down to protect the wood, and the departure board still announced a train to a city that had since changed its name.",
  ),
  plain(
    "en-2",
    "english",
    "“You’ll want to keep the receipts,” her uncle said, without looking up from the ledger. “Not because anyone will ask for them — nobody ever asks — but because in March you’ll be certain you paid twice, and you’ll need something to argue with.”",
  ),
  plain(
    "en-3",
    "english",
    "Between 1840 and 1870 the number of daily newspapers in the region rose from 14 to 61, while the price of a single copy fell by roughly two-thirds. Most of the new titles were short-lived; fewer than a quarter survived their fifth year, and many of those survived only by merging with a rival whose readers they had spent a decade insulting.",
  ),
  plain(
    "en-4",
    "english",
    "Photosynthesis is usually described as a single reaction, but it is better understood as two coupled systems. The first captures light and splits water, releasing oxygen as a by-product; the second uses the chemical energy produced by the first to fix carbon dioxide into sugars. Neither system is efficient on its own terms, and much of the plant’s internal regulation exists to keep the two in balance when the light changes faster than the chemistry can follow.",
  ),
  plain(
    "en-5",
    "english",
    "Internationalization, counterintuitively, is rarely the hardest part of shipping software abroad; the difficulties are in the assumptions nobody wrote down, such as which way a calendar week starts, whether a surname comes first, or how long a button label becomes after translation.",
  ),
  plain(
    "zh-1",
    "chinese",
    "车站已经关闭了十一年。玛拉第一次走进去的时候，售票台上的灰尘积得很均匀，像是有人特意铺上一层毡子来保护木头；发车牌上仍然写着开往某座城市的列车，而那座城市后来已经改了名字。",
  ),
  plain(
    "zh-2",
    "chinese",
    "“收据要留着，”舅舅头也不抬地说，“不是因为有人会查——从来没人查——而是到了三月，你一定会觉得自己付了两次钱，到时候总得有点东西拿来对账。”",
  ),
  plain(
    "zh-3",
    "chinese",
    "1840年至1870年间，该地区的日报数量从14种增加到61种，单份售价则下降了大约三分之二。新创办的报纸大多寿命很短，能撑过第五年的不到四分之一，其中不少还是靠与对手合并才活下来的，而它们此前花了整整十年嘲讽对方的读者。",
  ),
  plain(
    "zh-4",
    "chinese",
    "光合作用通常被描述为一个单一的反应，但更准确的理解是两个相互耦合的系统。第一个系统捕获光能并分解水，释放出氧气；第二个系统利用第一个系统产生的化学能，把二氧化碳固定为糖。两个系统各自的效率都不高，植物内部的大量调节机制，正是为了在光照变化快于化学反应的时候维持两者之间的平衡。",
  ),
  {
    id: "mx-1",
    kind: "mixed",
    runs: [
      { text: "To measure a paragraph, call " },
      { text: "prepare(text, font)", code: true },
      { text: " once and then " },
      { text: "layout(prepared, width, lineHeight)", code: true },
      {
        text: " for every width you need; the second call is pure arithmetic and never touches the DOM, so it is safe to run inside a resize handler.",
      },
    ],
  },
  {
    id: "mx-2",
    kind: "mixed",
    runs: [
      { text: "在 macOS 上，" },
      { text: "WKWebView", code: true },
      { text: " 使用系统的 WebKit 引擎渲染页面。调用 " },
      { text: "evaluateJavaScript(_:)", code: true },
      {
        text: " 可以在页面中执行脚本，结果通过回调返回给 Swift 代码；如果脚本返回 Promise，则应改用 ",
      },
      { text: "callAsyncJavaScript", code: true },
      { text: "。" },
    ],
  },
  {
    id: "mx-3",
    kind: "mixed",
    runs: [
      { text: "The reader’s selection is stored as a " },
      { text: "{ blockId, start, end }", code: true },
      {
        text: " triple rather than as a DOM range, because the DOM is rebuilt whenever the page is laid out again; 选区因此在重新分页之后仍然有效，即使同一段落被分到了两页上。",
      },
    ],
  },
  {
    id: "mx-4",
    kind: "mixed",
    runs: [
      { text: "如果段落的 CSS 设置了 " },
      { text: "text-wrap: pretty", code: true },
      { text: " 或 " },
      { text: "hyphens: auto", code: true },
      {
        text: "，浏览器的断行结果就会与 Pretext 的预测不同；在这种情况下，应当以浏览器的排版为准，并把 Pretext 的结果仅仅当作估算值来使用。",
      },
    ],
  },
];
