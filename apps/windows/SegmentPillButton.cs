using Microsoft.UI.Xaml.Controls.Primitives;

namespace Margent;

/// <summary>
/// Radio-style segmented ToggleButton that stays checked when clicked again, preventing WinUI's
/// default ToggleButton Checked -> Unchecked -> Checked visual-state flash on active pills.
/// </summary>
public sealed class SegmentPillButton : ToggleButton
{
    protected override void OnToggle()
    {
        if (IsChecked != true)
        {
            base.OnToggle();
        }
    }
}
