// The words that the service writes into answers in the reader's language: the state of a check
// while an answer is written, and labels and notices that are stored with it. They are part of the
// answer, as the model's own words are. Everything else that the interface says is translated by
// the web core from its message files.

type Wording = Readonly<Record<"en" | "zh-Hans", string>>;

const WORDINGS = {
  sourcePassage: { en: "Source passage", "zh-Hans": "原文段落" },
  outsideContext: { en: "Outside context", "zh-Hans": "补充背景" },
  quoteUnmatched: {
    en: "[Quotation could not be matched to the source]",
    "zh-Hans": "〔引文未能与原文匹配〕",
  },
  noQuotation: {
    en: "This answer includes no source quotation to check.",
    "zh-Hans": "此回答未提供可核对的原文引句。",
  },
  checkingQuotations: {
    en: "Checking quotations (attempt {attempt} of {limit})…",
    "zh-Hans": "正在核对引文（{attempt}/{limit}）…",
  },
  repairingView: {
    en: "Repairing the interactive view (attempt {attempt} of {limit})…",
    "zh-Hans": "正在修复交互内容（{attempt}/{limit}）…",
  },
  checkingAnnotation: {
    en: "Annotation not applied. Checking the source and format ({attempt}/{limit})…",
    "zh-Hans": "批注未写入，正在核对原文和格式（{attempt}/{limit}）…",
  },
  repairUnfinished: {
    en: "Automatic correction did not finish. The usable content is still available. Retry the affected part.",
    "zh-Hans": "自动修复未完成。已保留可用内容，请重试有问题的部分。",
  },
  viewRange: {
    en: "Use unique ASCII parameter names. Each starting value and the plot’s initialX must fall within the corresponding limits.",
    "zh-Hans": "参数名应以英文字母开头且互不重复。请检查参数初始值和横坐标起点是否在各自范围内。",
  },
  viewExpression: {
    en: "The formula could not be plotted. Ask for a simpler expression.",
    "zh-Hans": "无法绘制这个公式，请使用更简单的表达式。",
  },
  viewFormat: {
    en: "The interactive view is missing data or contains unsupported fields. Ask for this view again.",
    "zh-Hans": "交互内容缺少数据或含有不支持的字段，请重新生成这一项。",
  },
  viewSource: {
    en: "The view needs a matching passage, table or listing from the readable text.",
    "zh-Hans": "无法核对这项内容引用的原文、表格或代码。请重新选择对应段落。",
  },
  viewColumns: {
    en: "The selected columns do not match the source table.",
    "zh-Hans": "所选列与原表不匹配。",
  },
  viewValues: {
    en: "The selected columns need numeric values in consistent units.",
    "zh-Hans": "所选列需要使用单位一致的数值。",
  },
  viewSize: {
    en: "This view is too large. Ask for fewer columns or a shorter passage.",
    "zh-Hans": "内容过大，请减少列数或缩短引文。",
  },
} satisfies Record<string, Wording>;

export type ReaderText = keyof typeof WORDINGS;

/** The wording in the language of the BCP 47 tag, in English for a language without its own. */
export function readerText(
  language: string | undefined,
  text: ReaderText,
  values: Readonly<Record<string, string | number>> = {},
): string {
  const wording = WORDINGS[text][/^zh(?:-|$)/iu.test(language ?? "") ? "zh-Hans" : "en"];
  return wording.replace(/\{(\w+)\}/gu, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The text ${text} needs the value ${name}.`);
    return String(value);
  });
}
