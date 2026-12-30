using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;

namespace Margent;

public sealed partial record LibraryRow
{
    internal string Size { get; init; } = "medium";
    public double CoverWidth => Size switch { "small" => 104, "large" => 160, _ => 132 };
    public double CoverHeight => CoverWidth * 1.5;
    public string MenuLabel { get; init; } = "";
    public string Caption => $"{Title}\n{Detail}";
    public double ShelfHeight => CoverHeight + 4;
    public double TileHeight => ShelfHeight + 86;
    public double CoverFontSize => Size switch { "small" => 13, "large" => 17, _ => 15 };
    public string Initial => System.Globalization.StringInfo.GetNextTextElement(Title.TrimStart());
    public double ThumbnailWidth => Size switch { "small" => 32, "large" => 48, _ => 40 };
    public double ThumbnailHeight => ThumbnailWidth * 1.5;
    public SolidColorBrush CoverFill => new(WindowsPalette.ParseHex(CoverColor));
}

public sealed partial record LibraryNotice
{
    public string DismissLabel { get; init; } = "";
    public string ActionLabel { get; init; } = "";
    public Visibility ActionVisibility => ActionLabel.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
    public Visibility DismissVisibility => CanDismiss ? Visibility.Visible : Visibility.Collapsed;
}

public sealed partial record OutlineEntry
{
    public Thickness Indent => new(Math.Min(Depth, 8) * 14, 0, 0, 0);
    public Visibility DetailVisibility => Detail.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
    public Visibility IconVisibility => Folder is not null || File ? Visibility.Visible : Visibility.Collapsed;
    public Visibility CountVisibility => Folder is null ? Visibility.Collapsed : Visibility.Visible;
    public string Icon => Folder is null ? "\uE8A5" : Expanded ? "\uE70D" : "\uE76C";
    public string CountText => FileCount.ToString();
    public double TitleOpacity => BlockId is null ? 1.0 : 0.86;
    public Windows.UI.Text.FontWeight TitleWeight => Current || Folder is not null
        ? Microsoft.UI.Text.FontWeights.SemiBold
        : Microsoft.UI.Text.FontWeights.Normal;
    public double FontSize => BlockId is null ? 13.5 : 13.0;
}
