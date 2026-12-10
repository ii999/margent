using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;

namespace Margent;

/// <summary>A choice whose checked state follows the displayed view or preference.</summary>
public sealed class SegmentPillButton : ToggleButton
{
    protected override void OnPointerReleased(PointerRoutedEventArgs e)
    {
        var point = e.GetCurrentPoint(this).Position;
        if (point.X < 0 || point.X >= ActualWidth || point.Y < 0 || point.Y >= ActualHeight)
        {
            ReleasePointerCapture(e.Pointer);
        }
        base.OnPointerReleased(e);
    }

    protected override void OnToggle()
    {
        // Click requests the choice. The owner checks the group when it applies the result.
    }
}
