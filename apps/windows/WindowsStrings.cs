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
    public string About => IsChinese ? "关于 Margent" : "About Margent";
    public string NewWindow => IsChinese ? "新建窗口" : "New window";
    public string CheckDocumentUpdates => IsChinese ? "检查原文更新" : "Check for source updates";
    public string ToggleTools => IsChinese ? "显示或隐藏阅读工具" : "Show or hide reading tools";
    public string SetupModels => IsChinese ? "设置模型" : "Set up a model";
    public string SetupHint => IsChinese
        ? "登录订阅或添加 API 密钥，即可选中文字获取解释和背景。"
        : "Sign in or add an API key to explain a selection or get background as you read.";
    public string ReleaseNotice(string version, string current) => IsChinese
        ? $"Margent {version} 已发布。当前版本为 {current}。"
        : $"Margent {version} is available. You’re using {current}.";
    public string ViewRelease => IsChinese ? "查看新版" : "View release";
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

    // Notification area
    public string TrayOpen => IsChinese ? "打开 Margent" : "Open Margent";
    public string TrayPhones => IsChinese ? "移动设备" : "Mobile access";
    public string TrayQuit => IsChinese ? "退出 Margent" : "Quit Margent";

    public string SearchLibraryPlaceholder => IsChinese ? "搜索书名、作者或来源…" : "Search title, author, or origin…";
    public string ClearSearch => IsChinese ? "清除搜索" : "Clear search";
    public string ResetFilters => IsChinese ? "显示全部" : "Show all sources";
    public string FilterContents => IsChinese ? "搜索章节或标题" : "Search chapters and headings";
    public string FilterFiles => IsChinese ? "搜索文件、路径或标题" : "Search files, paths, and headings";
    public string NoFiles => IsChinese ? "没有匹配的文件" : "No matching files";
    public string ExpandFolders => IsChinese ? "展开所有文件夹" : "Expand all folders";
    public string CollapseFolders => IsChinese ? "折叠所有文件夹" : "Collapse all folders";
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
    public string AccentColor => IsChinese ? "界面强调色" : "Accent color";
    public string AgentColor => IsChinese ? "智能体批注色" : "Agent annotations";
    public string ColorName(string choice) => choice switch
    {
        "system" => IsChinese ? "跟随系统" : "System",
        "match" => IsChinese ? "跟随强调色" : "Match accent",
        "teal" => IsChinese ? "青黛" : "Teal",
        "cobalt" => IsChinese ? "墨蓝" : "Cobalt",
        "forest" => IsChinese ? "松绿" : "Forest",
        "indigo" => IsChinese ? "靛紫" : "Indigo",
        "plum" => IsChinese ? "绛梅" : "Plum",
        _ => IsChinese ? "石墨" : "Graphite",
    };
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
    public string TwoPage => IsChinese ? "双页阅读" : "Two pages";
    public string NeedsLandscape => IsChinese ? "请加宽窗口以显示双页。" : "Widen the window to show two pages.";
    public string LiveVoice => IsChinese ? "实时语音（Beta）" : "Live voice (Beta)";
    public string EndVoice => IsChinese ? "结束语音" : "End voice";
    public string EnterFullScreen => IsChinese ? "进入全屏 (F11)" : "Enter full screen (F11)";
    public string ExitFullScreen => IsChinese ? "退出全屏 (F11)" : "Exit full screen (F11)";
    public string PageTurnHeader => IsChinese ? "翻页动画" : "Page turn";
    public string PageTurnNone => IsChinese ? "无" : "Instant";
    public string PageTurnFade => IsChinese ? "淡入淡出" : "Fade";
    public string PageTurnSlide => IsChinese ? "滑动" : "Slide";
    public string PageTurnCover => IsChinese ? "覆盖" : "Cover";
    public string MoreTypographyHeader => IsChinese ? "更多排版细节" : "Spacing & page turn";
    public string InsertedBlocks => IsChinese ? "插入内容" : "Inserted blocks";
    public string MarginNotes => IsChinese ? "旁注" : "Margin notes";
    public string StyleRule => IsChinese ? "竖线" : "Rule";
    public string StyleSheet => IsChinese ? "底色" : "Sheet";
    public string StyleIndented => IsChinese ? "缩进" : "Indented";
    public string StyleCard => IsChinese ? "卡片" : "Card";
    public string StylePlain => IsChinese ? "纯文本" : "Plain";

    // AI Model Credentials & Custom Endpoints
    public string ProvidersDialogTitle => IsChinese ? "模型与凭据" : "Models & Credentials";
    public string CredentialsChangeFailed => IsChinese ? "无法保存模型提供商设置" : "Margent could not save the model provider settings";
    public string ProvidersDialogSubtitle => IsChinese
        ? "订阅凭据和 API 密钥由 Windows 为当前用户加密，仅通过本地进程管道传递给阅读服务。"
        : "Windows protects subscription credentials and API keys for your account. They reach the reading service through a private pipe.";
    public string BuiltInProvidersHeader => IsChinese ? "API 密钥" : "API keys";
    public string Subscriptions => IsChinese ? "订阅登录" : "Subscriptions";
    public string SignIn => IsChinese ? "登录" : "Sign in";
    public string SignInAgain => IsChinese ? "重新登录" : "Sign in again";
    public string SignOut => IsChinese ? "退出登录" : "Sign out";
    public string SignedIn => IsChinese ? "已登录" : "Signed in";
    public string SignedOut => IsChinese ? "未登录" : "Signed out";
    public string SignInRequired => IsChinese ? "需要重新登录" : "Sign in again to reconnect";
    public string SignInWith(string name) => IsChinese ? $"登录 {name}" : $"Sign in to {name}";
    public string PlanPrivacy => IsChinese
        ? "请在浏览器中登录。Windows 会为当前用户加密保存凭据。使用量计入订阅额度，退出登录仅移除本机授权。"
        : "Sign in through your browser. Windows encrypts the saved credentials for your account. Usage counts toward your plan. Signing out removes access on this PC and keeps your subscription active.";
    public string AgreeAndContinue => IsChinese ? "同意并继续" : "Agree and continue";
    public string Next => IsChinese ? "继续" : "Continue";
    public string OpenBrowser => IsChinese ? "在浏览器中打开" : "Open browser";
    public string ChooseSignIn => IsChinese ? "选择登录方式" : "Choose how to sign in";
    public string UseDeviceCode => IsChinese ? "使用设备代码" : "Use device code";
    public string EnterpriseDomain => IsChinese ? "企业域名（个人账户请留空）" : "Enterprise domain (leave blank for personal accounts)";
    public string WaitingForSignIn => IsChinese ? "正在等待登录…" : "Waiting for sign-in…";
    public string SavingAccount => IsChinese ? "正在保存账户…" : "Saving account…";
    public string BrowserHelp => IsChinese ? "请在浏览器中完成登录，然后返回 Margent。" : "Finish signing in through your browser, then return to Margent.";
    public string ManualCode => IsChinese ? "如果未自动返回，请粘贴重定向网址或授权码" : "If you aren’t returned automatically, paste the redirect URL or authorization code";
    public string Submit => IsChinese ? "提交" : "Submit";
    public string DeviceCodeHelp(string host) => IsChinese ? $"打开 {host}，输入下方的一次性代码。" : $"Open {host} and enter this one-time code.";
    public string CopyCode => IsChinese ? "复制代码" : "Copy code";
    public string Copied => IsChinese ? "已复制" : "Copied";
    public string SignInError(string? reason) => reason switch
    {
        "port" => IsChinese ? "登录端口 1455 正在使用中。请关闭其他登录窗口后重试。" : "Sign-in port 1455 is busy. Close other sign-in windows and retry.",
        "expired" => IsChinese ? "登录已过期，请重试。" : "Sign-in expired. Please retry.",
        "save" => IsChinese ? "无法保存订阅凭据。请检查 Windows 账户和存储空间。" : "Could not save subscription credentials. Check your Windows account and storage.",
        "disconnected" => IsChinese ? "阅读服务已断开。请在重新连接后重试。" : "The reading service disconnected. Retry when it reconnects.",
        "busy" => IsChinese ? "请先完成另一窗口中的登录。" : "Finish signing in in the other window first.",
        "browser" => IsChinese ? "无法打开浏览器，请重试。" : "Could not open your browser. Try again.",
        _ => IsChinese ? "无法完成登录，请重试。" : "Could not complete sign-in. Please try again.",
    };
    public string CustomEndpointsHeader => IsChinese ? "OpenAI 兼容端点" : "OpenAI-compatible endpoints";
    public string NoCustomEndpoints => IsChinese
        ? "尚未添加自定义端点。可接入 DeepSeek、OpenRouter、硅基流动，或本机运行的 Ollama / LM Studio。"
        : "No custom endpoints added yet. Connect DeepSeek, OpenRouter, or local Ollama / LM Studio.";
    public string HasApiKey => IsChinese ? "已添加 API 密钥" : "API key saved";
    public string RetiredProvider => IsChinese
        ? "Margent 已不再支持此提供商，你可以移除已保存的密钥。"
        : "Margent no longer offers this provider. You can remove its saved key.";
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

    public string ProviderRiskTitle => IsChinese ? "使用风险" : "Usage risk";
    public string? ProviderRisk(string providerId) => providerId switch
    {
        "plan-openai-codex" => IsChinese
            ? "登录时会使用 Codex 的客户端 ID。OpenAI 未明确授权 Margent 使用该 ID，可能会限制你使用 Codex。"
            : "This sign-in uses the Codex client ID. OpenAI hasn’t confirmed that Margent can use this ID and may restrict access.",
        "plan-github-copilot" => IsChinese
            ? "登录时，GitHub 收到的客户端标识是 VS Code。GitHub 可能因此限制你使用 Copilot。"
            : "This sign-in identifies Margent as VS Code. GitHub may restrict your Copilot access as a result.",
        "plan-xai" => IsChinese
            ? "登录时会申请 Grok 命令行工具的权限。在 Margent 中使用这些权限可能导致订阅访问受限。"
            : "This sign-in requests permissions for the Grok command-line tool. xAI may restrict access if you use those permissions in Margent.",
        "plan-kimi-coding" => IsChinese
            ? "Kimi 未明确授权 Margent 使用这种登录方式。Kimi Code 仅限个人交互使用，自动扫描或批量改写可能导致账户受限。"
            : "Kimi hasn’t confirmed this sign-in method for Margent. Kimi Code is for personal, interactive use only. Automatic scans and batch rewrites may lead to usage restrictions.",
        "kimi-coding" => IsChinese
            ? "Kimi Code 仅限个人交互使用，自动扫描或批量改写可能导致账户受限。"
            : "Kimi Code is for personal, interactive use only. Automatic scans and batch rewrites may lead to usage restrictions.",
        "opencode-go" => IsChinese
            ? "OpenCode Go 面向编程助手。使用它处理阅读任务时，请求可能受到限制或被拒绝。"
            : "OpenCode Go is designed for coding agents. Reading requests from Margent may be limited or rejected.",
        _ => null,
    };

    public string NoticeTitle(string target) =>
        IsChinese ? $"向 {target} 发送阅读内容的隐私说明" : $"Sending reading content to {target}";
    public string NoticeBody(string target) => IsChinese
        ? $"书库保存在本机。解释、改写、规则、扫描和问答可能会将整本书的内容、选段、输入或说出的指令，以及相关的笔记、读者档案和阅读历史发给 {target}。\n\n提供商会按其条款和隐私政策处理内容。Margent 没有自己的服务器，不会收到这些内容。请确认你有权这样使用导入的文档。"
        : $"Your library stays on this PC. Explanations, rewrites, rules, scans and discussions may send {target} the whole document, selections, typed or spoken instructions, and relevant notes, reader profile and reading history.\n\nThe provider’s terms and privacy policy apply. Margent has no server of its own and receives none of this content. Make sure you have the right to use your documents this way.";
    public string EndpointNoticeTarget(string name, string host) =>
        IsChinese ? $"{name}（{host}）" : $"{name} ({host})";
    public string EndpointModelsSummary(int count) =>
        IsChinese ? $"{count} 个模型" : count == 1 ? "1 model" : $"{count} models";
    public string ValidationEndpointError => IsChinese
        ? "请检查名称、有效的 http/https 接口地址（不含 ? # @）、至少一个不重复的模型 ID（上下文 >= 1024，最大输出 <= 上下文）以及 API 密钥。"
        : "Check display name, valid http/https Base URL (no ? # @), at least one unique Model ID (context >= 1024, max output <= context), and API key.";
}
