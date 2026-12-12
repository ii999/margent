using System.Globalization;

namespace Margent;

internal sealed class WindowsStrings
{
    public bool IsChinese { get; }

    private WindowsStrings(bool isChinese) => IsChinese = isChinese;

    public static WindowsStrings ForLanguage(string? preference)
    {
        var zh = preference switch
        {
            "zh-Hans" => true,
            "en" => false,
            _ => CultureInfo.CurrentUICulture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase),
        };
        return zh ? Chinese : English;
    }

    public static readonly WindowsStrings English = new(false);
    public static readonly WindowsStrings Chinese = new(true);

    // App & status
    public string AppName => "Margent";
    public string Starting => IsChinese ? "正在启动 Margent…" : "Starting Margent…";
    public string StartingSubtitle => IsChinese ? "正在准备本地阅读服务与书库" : "Preparing your local reading service and library";
    public string Reconnecting => IsChinese ? "正在重新连接阅读器…" : "Reconnecting to the reader…";
    public string Retry => IsChinese ? "重试" : "Retry";
    public string Close => IsChinese ? "关闭" : "Close";
    public string Cancel => IsChinese ? "取消" : "Cancel";
    public string Dismiss => IsChinese ? "知道了" : "Dismiss";
    public string WebView2Missing => IsChinese
        ? "需要安装 Microsoft Edge WebView2 Runtime。请安装后重试。"
        : "Microsoft Edge WebView2 Runtime is required. Install it and retry.";
    public string OpenFailed => IsChinese
        ? "Margent 无法打开阅读器或数据文件夹。"
        : "Margent could not open its reader or data folder.";
    public string ServiceStoppedRepeatedly => IsChinese
        ? "Margent 服务多次意外停止。"
        : "The Margent service stopped repeatedly.";
    public string ServiceStartFailed => IsChinese
        ? "Margent 无法启动本地服务。"
        : "Margent could not start its service.";

    // Library header & controls
    public string LibraryTitle => IsChinese ? "书库" : "Library";
    public string Import => IsChinese ? "导入" : "Import";
    public string ImportFirst => IsChinese ? "导入书籍或文档" : "Import books or documents";
    public string ImportFiles => IsChinese ? "文件" : "Files";
    public string ImportFolder => IsChinese ? "Markdown 文件夹" : "Markdown folder";
    public string ImportWebPage => IsChinese ? "网页" : "Web page";
    public string ImportWebDialogTitle => IsChinese ? "导入网页" : "Import a web page";
    public string ImportWebDialogBody => IsChinese
        ? "Margent 会获取网页正文与图片副本，离线保存在本地书库中。"
        : "Margent fetches the article text and a local copy of its images for offline reading.";
    public string WebAddressHeader => IsChinese ? "网页地址" : "Web address";
    public string FindPassages => IsChinese ? "查找段落" : "Find passages";
    public string FindPassagesTooltip => IsChinese ? "在书库中查找段落 (Ctrl+F)" : "Find passages in library (Ctrl+F)";
    public string Settings => IsChinese ? "设置" : "Settings";
    public string SettingsTooltip => IsChinese ? "设置 (Ctrl+,)" : "Settings (Ctrl+,)";

    // Mobile access
    public string Phones => IsChinese ? "手机" : "Phones";
    public string PhoneAccess => IsChinese ? "手机访问" : "Phone access";
    public string PhoneAccessHint => IsChinese
        ? "让同一网络上的配对手机读取这台电脑的书库。关闭窗口后，Margent 会留在系统托盘。"
        : "Let paired phones on the same network read this computer’s library. Margent stays in the notification area when you close the window.";
    public string PhoneAddress => IsChinese ? "监听地址" : "Listen address";
    public string PhonePort => IsChinese ? "端口" : "Port";
    public string PhonePortHint => IsChinese ? "请输入 1024 到 65535 之间的端口号。" : "Enter a port between 1024 and 65535.";
    public string PhoneAccessOff => IsChinese ? "访问已关闭" : "Access is off";
    public string PhoneAccessOnline => IsChinese ? "可以连接" : "Ready to connect";
    public string PhoneAccessOffline => IsChinese ? "暂时无法连接" : "Unavailable";
    public string PhoneAccessLoading => IsChinese ? "正在获取手机访问状态…" : "Checking phone access…";
    public string PhoneAccessUnavailable => IsChinese ? "暂时无法获取手机访问状态。" : "Phone access status is temporarily unavailable.";
    public string PhoneAddressesEmpty => IsChinese ? "未找到可用的网络地址。" : "No network addresses available.";
    public string PhoneAccessEnable => IsChinese ? "启用访问" : "Enable access";
    public string PhoneAccessDisable => IsChinese ? "关闭访问" : "Turn off access";
    public string PhoneEndpointApply => IsChinese ? "应用地址和端口" : "Apply address and port";
    public string PhoneAccessChangeFailed => IsChinese ? "无法更改手机访问设置。" : "Could not change phone access.";
    public string PhonePairing => IsChinese ? "配对手机" : "Pair a phone";
    public string PhonePairingHint => IsChinese
        ? "用手机上的 Margent 扫描二维码。二维码有效期为两分钟，只能使用一次。"
        : "Scan in Margent on your phone. The QR code lasts two minutes and can be used once.";
    public string PhonePairingShow => IsChinese ? "显示配对二维码" : "Show pairing QR code";
    public string PhonePairingRenew => IsChinese ? "生成新二维码" : "Generate new QR code";
    public string PhonePairingCode => IsChinese ? "手机配对二维码" : "Phone pairing QR code";
    public string PhonePairingFailed => IsChinese ? "无法生成配对二维码。" : "Could not generate a pairing code.";
    public string PairedPhones => IsChinese ? "已配对手机" : "Paired phones";
    public string PairedPhonesEmpty => IsChinese ? "还没有配对手机。" : "No phones paired yet.";
    public string RevokePhone => IsChinese ? "撤销" : "Revoke";
    public string RevokePhonePrompt(string name) => IsChinese
        ? $"撤销“{name}”的访问权限？这部手机需要重新配对。"
        : $"Revoke access for “{name}”? This phone will need to pair again.";
    public string RevokePhoneFailed => IsChinese ? "无法撤销这部手机的访问权限。" : "Could not revoke access for this phone.";
    public string TrayOpen => IsChinese ? "打开 Margent" : "Open Margent";
    public string TrayQuit => IsChinese ? "退出 Margent" : "Quit Margent";

    public string? PhoneAccessProblem(string? problem) => problem switch
    {
        null => null,
        "Selected port is already in use." => IsChinese
            ? "所选端口已被占用或被 Windows 系统保留，请尝试其他端口。"
            : "The selected port is already in use or reserved by Windows. Try another port.",
        "Selected address is unavailable." => IsChinese ? "所选地址当前不可用。" : "The selected address is unavailable.",
        "Cannot inspect network addresses." => IsChinese ? "无法读取网络地址。" : "Could not read network addresses.",
        "Invalid desktop TLS identity." or "Desktop TLS identity is unavailable." => IsChinese
            ? "无法从 Windows 凭据管理器加载手机配对身份。"
            : "Could not load the pairing identity from Windows Credential Manager.",
        "Cannot read mobile access settings." or "Cannot commit mobile access settings." => IsChinese
            ? "无法读取或保存手机访问设置。"
            : "Could not read or save phone access settings.",
        _ => IsChinese ? "无法启动手机访问。" : "Could not start phone access.",
    };

    public string SearchLibraryPlaceholder => IsChinese ? "搜索书名、作者或来源…" : "Search title, author, or origin…";
    public string ClearSearch => IsChinese ? "清除搜索" : "Clear search";
    public string ResetFilters => IsChinese ? "显示全部" : "Show all sources";
    public string FilterContents => IsChinese ? "搜索章节或标题" : "Search chapters and headings";
    public string NoSections => IsChinese ? "没有匹配的章节或标题" : "No matching sections";
    public string FilterSources => IsChinese ? "筛选来源" : "Filter sources";
    public string FilterAll => IsChinese ? "全部" : "All sources";
    public string FilterBooks => IsChinese ? "书籍" : "Books";
    public string FilterDocs => IsChinese ? "文档" : "Documents";
    public string FilterOwn => IsChinese ? "我的写作" : "My writing";
    public string DisplayOptions => IsChinese ? "显示" : "View";
    public string DisplayOptionsTitle => IsChinese ? "显示选项" : "Display options";
    public string LayoutHeader => IsChinese ? "排列方式" : "Layout";
    public string LayoutGrid => IsChinese ? "网格" : "Grid";
    public string LayoutList => IsChinese ? "列表" : "List";
    public string SortHeader => IsChinese ? "排序方式" : "Sort by";
    public string SortRecent => IsChinese ? "最近添加" : "Recently imported";
    public string SortTitle => IsChinese ? "书名" : "Title";
    public string SortAuthor => IsChinese ? "作者" : "Author";
    public string SizeHeader => IsChinese ? "显示大小" : "Item size";
    public string SizeSmall => IsChinese ? "小" : "Small";
    public string SizeMedium => IsChinese ? "中" : "Medium";
    public string SizeLarge => IsChinese ? "大" : "Large";
    public string DropHintTitle => IsChinese ? "松开即可导入到书库" : "Drop to import into Library";
    public string DropHintSubtitle => IsChinese ? "支持 EPUB、AZW3、MOBI、Markdown 文件或文件夹、纯文本" : "EPUB, AZW3, MOBI, Markdown files or folders, and plain text";
    public string EmptyLibrarySubtitle => IsChinese
        ? "将电子书、Markdown 或文本文件拖到这里，也可以从文件夹或网页导入。"
        : "Drop an ebook, Markdown or text file here, or import a folder or web page.";
    public string ItemCount(int count) => IsChinese ? $"{count} 项" : count == 1 ? "1 item" : $"{count} items";

    // Context menu
    public string OpenSource => IsChinese ? "打开" : "Open";
    public string SourceDetails => IsChinese ? "来源详情与操作" : "Source details";
    public string MoreActions => IsChinese ? "更多操作" : "More actions";

    // Reader toolbar
    public string ReaderFallbackTitle => IsChinese ? "阅读器" : "Reader";
    public string BackToLibraryTooltip => IsChinese ? "返回书库" : "Back to Library";
    public string GoBack => IsChinese ? "返回" : "Back";
    public string GoBackTooltip => IsChinese ? "返回上一位置 (Alt+←)" : "Return to previous passage (Alt+Left)";
    public string Contents => IsChinese ? "目录" : "Contents";
    public string Files => IsChinese ? "文件目录" : "Files";
    public string ContentsTooltip => IsChinese ? "目录 (Ctrl+Shift+O)" : "Contents (Ctrl+Shift+O)";
    public string ReadingMode => IsChinese ? "阅读视图" : "Reading mode";
    public string ModeScroll => IsChinese ? "滚动" : "Scroll";
    public string ModePages => IsChinese ? "分页" : "Pages";
    public string Appearance => IsChinese ? "外观与排版" : "Appearance";
    public string FindInDocument => IsChinese ? "查找" : "Find";
    public string FindInDocumentTooltip => IsChinese ? "在文档中查找 (Ctrl+F)" : "Find in document (Ctrl+F)";
    public string Patches => IsChinese ? "补丁" : "Patches";
    public string DetachedPatches(int count) => IsChinese ? $"{count} 处脱离" : $"{count} detached";
    public string DetachedPatchesTooltip(int count) => IsChinese ? $"脱离原文的补丁（{count}）" : $"Detached patches ({count})";
    public string Rules => IsChinese ? "规则" : "Rules";
    public string Versions => IsChinese ? "版本" : "Versions";
    public string Conversation => IsChinese ? "聊天" : "Conversation";
    public string ConversationTooltip => IsChinese ? "聊天面板 (Ctrl+J)" : "Conversation panel (Ctrl+J)";
    public string CommandPalette => IsChinese ? "命令面板" : "Command palette";
    public string CommandPaletteTooltip => IsChinese ? "命令面板 (Ctrl+K)" : "Command palette (Ctrl+K)";
    public string PreviousPage => IsChinese ? "上一页" : "Previous page";
    public string NextPage => IsChinese ? "下一页" : "Next page";

    // Appearance flyout
    public string ThemeHeader => IsChinese ? "阅读纸张" : "Theme";
    public string ThemeLight => IsChinese ? "浅色" : "Light";
    public string ThemeSepia => IsChinese ? "米黄" : "Sepia";
    public string ThemeDark => IsChinese ? "深色" : "Dark";
    public string ThemeOled => IsChinese ? "纯黑" : "OLED";
    public string TypefaceHeader => IsChinese ? "字体" : "Typeface";
    public string FontSerif => IsChinese ? "宋体" : "Cambria";
    public string FontCharter => IsChinese ? "仿宋" : "Georgia";
    public string FontSans => IsChinese ? "微软雅黑" : "Segoe UI";
    public string FontKai => IsChinese ? "楷体" : "Palatino";
    public string FontMono => IsChinese ? "等宽" : "Consolas";
    public string TextSizeHeader => IsChinese ? "字号" : "Text size";
    public string DecreaseTextSize => IsChinese ? "缩小文字 (Ctrl+-)" : "Decrease text size (Ctrl+-)";
    public string IncreaseTextSize => IsChinese ? "放大文字 (Ctrl++)" : "Increase text size (Ctrl++)";
    public string ResetTypography => IsChinese ? "恢复默认" : "Reset";
    public string ColumnWidthHeader => IsChinese ? "版心宽度" : "Column width";
    public string WidthNarrow => IsChinese ? "窄" : "Narrow";
    public string WidthStandard => IsChinese ? "标准" : "Standard";
    public string WidthWide => IsChinese ? "宽" : "Wide";
    public string LineSpacingHeader => IsChinese ? "行距" : "Line spacing";
    public string ParagraphSpacingHeader => IsChinese ? "段距" : "Paragraph spacing";
    public string ParagraphTight => IsChinese ? "紧凑" : "Tight";
    public string ParagraphStandard => IsChinese ? "标准" : "Standard";
    public string ParagraphWide => IsChinese ? "宽松" : "Wide";
    public string LetterSpacingHeader => IsChinese ? "字距" : "Letter spacing";
    public string LetterNormal => IsChinese ? "标准" : "Normal";
    public string LetterRelaxed => IsChinese ? "适中" : "Relaxed";
    public string LetterWide => IsChinese ? "宽松" : "Wide";
    public string AlignmentHeader => IsChinese ? "对齐方式" : "Alignment";
    public string AlignStart => IsChinese ? "左对齐" : "Start";
    public string AlignJustify => IsChinese ? "两端对齐" : "Justified";
    public string PageTurnHeader => IsChinese ? "翻页动画" : "Page turn";
    public string PageTurnNone => IsChinese ? "无" : "Instant";
    public string PageTurnFade => IsChinese ? "淡入淡出" : "Fade";
    public string PageTurnSlide => IsChinese ? "滑动" : "Slide";
    public string PageTurnCover => IsChinese ? "覆盖" : "Cover";
    public string MoreTypographyHeader => IsChinese ? "更多排版细节" : "Spacing & page turn";

    // AI Model Credentials & Custom Endpoints
    public string ProvidersDialogTitle => IsChinese ? "模型提供商与 API 密钥" : "Model Providers & API Keys";
    public string CredentialsChangeFailed => IsChinese ? "无法保存模型提供商设置" : "Margent could not save the model provider settings";
    public string ProvidersDialogSubtitle => IsChinese
        ? "密钥加密保存在当前 Windows 用户的凭据管理器中，仅通过本地进程管道传递给阅读服务。"
        : "API keys are encrypted in your Windows Credential Manager and never exposed to web pages or logs.";
    public string BuiltInProvidersHeader => IsChinese ? "内置提供商" : "Built-in providers";
    public string CustomEndpointsHeader => IsChinese ? "OpenAI 兼容端点" : "OpenAI-compatible endpoints";
    public string NoCustomEndpoints => IsChinese
        ? "尚未添加自定义端点。可接入 DeepSeek、OpenRouter、硅基流动，或本机运行的 Ollama / LM Studio。"
        : "No custom endpoints added yet. Connect DeepSeek, OpenRouter, or local Ollama / LM Studio.";
    public string HasApiKey => IsChinese ? "已添加 API 密钥" : "API key saved";
    public string NoApiKey => IsChinese ? "未配置密钥" : "No API key";
    public string EndpointNeedsConsent => IsChinese ? "需确认发送地址授权" : "Address consent required";
    public string AddKeyButton => IsChinese ? "添加密钥" : "Add key";
    public string UpdateKeyButton => IsChinese ? "更新" : "Update";
    public string RemoveKeyButton => IsChinese ? "移除密钥" : "Remove key";
    public string RemoveButton => IsChinese ? "移除" : "Remove";
    public string EditButton => IsChinese ? "编辑" : "Edit";
    public string AddEndpointButton => IsChinese ? "添加 OpenAI 兼容端点" : "Add OpenAI-compatible endpoint";
    public string DoneButton => IsChinese ? "完成" : "Done";

    public string AddKeyForTitle(string providerName) =>
        IsChinese ? $"配置 {providerName} API 密钥" : $"API Key for {providerName}";
    public string ApiKeyHeader => IsChinese ? "API 密钥" : "API key";
    public string ApiKeyPlaceholder => IsChinese ? "粘贴提供商的 API Key…" : "Paste your provider API key…";
    public string EndpointKeyKeepPlaceholder => IsChinese
        ? "留空则继续使用已保存的密钥"
        : "Leave blank to keep the existing saved key";
    public string EndpointKeyLocalHint => IsChinese
        ? "提示：若连接本机无需鉴权的 Ollama / LM Studio，填入任意非空字符（如 local）即可。"
        : "Tip: For local servers without auth (Ollama / LM Studio), any non-empty token such as 'local' works.";
    public string SaveKeyButton => IsChinese ? "保存密钥" : "Save key";
    public string AgreeAndSaveKeyButton => IsChinese ? "同意并保存密钥" : "Agree & save key";

    public string AddEndpointTitle => IsChinese ? "添加 OpenAI 兼容端点" : "Add OpenAI-Compatible Endpoint";
    public string EditEndpointTitle(string name) => IsChinese ? $"编辑端点：{name}" : $"Edit Endpoint: {name}";
    public string QuickPresetsLabel => IsChinese ? "快速填入预设" : "Quick presets";
    public string EndpointNameHeader => IsChinese ? "显示名称" : "Display name";
    public string EndpointNamePlaceholder => IsChinese ? "例如：DeepSeek / Ollama 本地" : "e.g. DeepSeek or Local Ollama";
    public string EndpointBaseUrlHeader => IsChinese ? "接口基础地址 (Base URL)" : "Base URL";
    public string EndpointBaseUrlHelp => IsChinese
        ? "填写 /chat/completions 所在的基础路径，例如 https://api.deepseek.com/v1 或 http://127.0.0.1:11434/v1"
        : "The base URL preceding /chat/completions, e.g. https://api.example.com/v1 or http://127.0.0.1:11434/v1";
    public string EndpointUnencryptedWarning => IsChinese
        ? "注意：此地址使用未加密的 HTTP 连接远程主机，传输的密钥和文档段落可能被网络截获。"
        : "Warning: This HTTP address sends keys and passages unencrypted to a non-local host.";
    public string EndpointModelsHeader => IsChinese ? "可用模型列表（首项为该端点默认模型）" : "Models (first row is the endpoint default)";
    public string ModelIdHeader => IsChinese ? "模型 ID" : "Model ID";
    public string ContextWindowHeader => IsChinese ? "上下文窗口" : "Context";
    public string MaxTokensHeader => IsChinese ? "最大输出" : "Max output";
    public string AddModelRowButton => IsChinese ? "+ 添加模型" : "+ Add model";
    public string DeleteEndpointButton => IsChinese ? "删除端点" : "Delete endpoint";
    public string SaveEndpointButton => IsChinese ? "保存端点" : "Save endpoint";
    public string AgreeAndSaveEndpointButton => IsChinese ? "同意并保存端点" : "Agree & save endpoint";

    public string NoticeTitle(string target) =>
        IsChinese ? $"向 {target} 发送阅读内容的隐私说明" : $"Sending reading content to {target}";
    public string NoticeBody(string target) => IsChinese
        ? $"当你使用释义、改写、规则、导入扫描或聊天时，Margent 会将所选段落、相关上下文及你的读者档案直接发送至 {target}。请确认你信任该服务商并接受其数据处理条款。"
        : $"When you run explanations, rewrites, rules, scans, or chats, Margent sends selected passages, surrounding context, and your reader profile directly to {target}. Confirm that you trust this provider and accept its terms.";
    public string EndpointNoticeTarget(string name, string host) =>
        IsChinese ? $"{name}（{host}）" : $"{name} ({host})";
    public string EndpointModelsSummary(int count) =>
        IsChinese ? $"{count} 个模型" : count == 1 ? "1 model" : $"{count} models";
    public string ValidationEndpointError => IsChinese
        ? "请检查名称、有效的 http/https 接口地址（不含 ? # @）、至少一个不重复的模型 ID（上下文 >= 1024，最大输出 <= 上下文）以及 API 密钥。"
        : "Check display name, valid http/https Base URL (no ? # @), at least one unique Model ID (context >= 1024, max output <= context), and API key.";
}
