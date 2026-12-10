using System.Numerics;
using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace Margent;

/// <summary>
/// Auto-hiding, 1:1 draggable slim overlay scrollbar for WinUI 3 ScrollViewer and ListViewBase
/// surfaces. Stays hidden at rest (Opacity = 0, IsHitTestVisible = false), reveals as a slim 3px
/// indicator while scrolling, widens to 5px on rail hover, and widens to 7px while actively dragged.
/// </summary>
public sealed class SlimScrollBar : Grid
{
    private const double RailWidth = 12.0;
    private const double TrackInset = 5.0;
    private const double MinThumbHeight = 24.0;
    private const double SlimThumbWidth = 3.0;
    private const double HoverThumbWidth = 5.0;
    private const double DragThumbWidth = 7.0;
    private static readonly TimeSpan HideDelay = TimeSpan.FromMilliseconds(750);

    private readonly Border _track;
    private readonly Border _thumb;
    private readonly DispatcherQueueTimer _hideTimer;
    private readonly PointerEventHandler _hostPointerMovedHandler;
    private readonly PointerEventHandler _hostPointerExitedHandler;

    private FrameworkElement? _host;
    private ScrollViewer? _scrollViewer;
    private long _visibilityToken;
    private long _scrollableHeightToken;
    private double _lastVerticalOffset;
    private bool _hasInitialOffset;
    private bool _scrollVisible;
    private bool _hovered;
    private bool _railPointerInside;
    private uint? _dragPointerId;
    private bool Dragging => _dragPointerId.HasValue;
    private double _grabOffset;

    private readonly record struct ScrollMetrics(
        bool Scrollable,
        double ScrollableHeight,
        double TrackHeight,
        double MaxTravel,
        double ThumbHeight,
        double ThumbTop);

    public SlimScrollBar()
    {
        Width = RailWidth;
        HorizontalAlignment = HorizontalAlignment.Right;
        VerticalAlignment = VerticalAlignment.Stretch;
        Background = new SolidColorBrush(Colors.Transparent);
        Opacity = 0.0;
        IsHitTestVisible = false;
        Canvas.SetZIndex(this, 24);
        OpacityTransition = new ScalarTransition { Duration = TimeSpan.FromMilliseconds(150) };

        _track = new Border
        {
            Width = 9.0,
            CornerRadius = new CornerRadius(4.5),
            HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Stretch,
            Margin = new Thickness(0, TrackInset, 1.5, TrackInset),
            Opacity = 0.0,
            IsHitTestVisible = false,
            OpacityTransition = new ScalarTransition { Duration = TimeSpan.FromMilliseconds(130) },
        };

        _thumb = new Border
        {
            Width = SlimThumbWidth,
            Height = MinThumbHeight,
            CornerRadius = new CornerRadius(SlimThumbWidth / 2.0),
            HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(0, 0, 2.5, 0),
            Opacity = 0.58,
            IsHitTestVisible = false,
            OpacityTransition = new ScalarTransition { Duration = TimeSpan.FromMilliseconds(120) },
        };

        ApplyThemeBrushes();
        Children.Add(_track);
        Children.Add(_thumb);

        _hideTimer = DispatcherQueue.CreateTimer();
        _hideTimer.Interval = HideDelay;
        _hideTimer.IsRepeating = false;
        _hideTimer.Tick += (_, _) =>
        {
            if (!_hovered && !Dragging)
            {
                _scrollVisible = false;
                UpdateVisualState();
            }
        };

        _hostPointerMovedHandler = HandleHostPointerMoved;
        _hostPointerExitedHandler = HandleHostPointerExited;

        PointerEntered += HandleRailPointerEntered;
        PointerExited += HandleRailPointerExited;
        PointerPressed += HandleRailPointerPressed;
        PointerMoved += HandleRailPointerMoved;
        PointerReleased += HandleRailPointerReleased;
        PointerCanceled += (_, e) => FinishDrag(e);
        PointerCaptureLost += (_, e) => FinishDrag(e);
        ActualThemeChanged += (_, _) => ApplyThemeBrushes();
        SizeChanged += (_, _) => SyncMetrics();
    }

    public static Grid Wrap(ScrollViewer scrollViewer)
    {
        scrollViewer.VerticalScrollBarVisibility = ScrollBarVisibility.Hidden;
        var container = new Grid();
        var bar = new SlimScrollBar();
        container.Children.Add(scrollViewer);
        container.Children.Add(bar);
        bar.Attach(scrollViewer);
        return container;
    }

    public void Attach(FrameworkElement host)
    {
        if (ReferenceEquals(_host, host))
        {
            return;
        }
        Detach();

        _host = host;
        host.Loaded += HandleHostLoaded;
        host.Unloaded += HandleHostUnloaded;
        host.SizeChanged += HandleHostSizeChanged;
        host.AddHandler(PointerMovedEvent, _hostPointerMovedHandler, handledEventsToo: true);
        host.AddHandler(PointerExitedEvent, _hostPointerExitedHandler, handledEventsToo: true);
        _visibilityToken = host.RegisterPropertyChangedCallback(VisibilityProperty, HandleHostVisibilityChanged);

        SyncHostVisibility();
        TryBindScrollViewer();
    }

    private void Detach()
    {
        _hideTimer.Stop();
        UnbindScrollViewer();
        if (_host is not null)
        {
            _host.Loaded -= HandleHostLoaded;
            _host.Unloaded -= HandleHostUnloaded;
            _host.SizeChanged -= HandleHostSizeChanged;
            _host.RemoveHandler(PointerMovedEvent, _hostPointerMovedHandler);
            _host.RemoveHandler(PointerExitedEvent, _hostPointerExitedHandler);
            _host.UnregisterPropertyChangedCallback(VisibilityProperty, _visibilityToken);
            _host = null;
        }
    }

    private void HandleHostLoaded(object sender, RoutedEventArgs e)
    {
        ApplyThemeBrushes();
        SyncHostVisibility();
        TryBindScrollViewer();
        SyncMetrics();
    }

    private void HandleHostUnloaded(object sender, RoutedEventArgs e)
    {
        _hideTimer.Stop();
        _dragPointerId = null;
        _hovered = false;
        _railPointerInside = false;
        _scrollVisible = false;
        UpdateVisualState();
    }

    private void HandleHostSizeChanged(object sender, SizeChangedEventArgs e)
    {
        TryBindScrollViewer();
        SyncMetrics();
    }

    private void HandleHostVisibilityChanged(DependencyObject sender, DependencyProperty dp) =>
        SyncHostVisibility();

    private void SyncHostVisibility()
    {
        if (_host is null)
        {
            return;
        }
        if (_host.Visibility != Visibility.Visible)
        {
            _hideTimer.Stop();
            _dragPointerId = null;
            _hovered = false;
            _railPointerInside = false;
            _scrollVisible = false;
            Visibility = Visibility.Collapsed;
            UpdateVisualState();
        }
        else
        {
            Visibility = Visibility.Visible;
            TryBindScrollViewer();
            SyncMetrics();
        }
    }

    private void TryBindScrollViewer()
    {
        if (_scrollViewer is not null || _host is null)
        {
            return;
        }
        var resolved = _host as ScrollViewer ?? FindDescendantScrollViewer(_host);
        if (resolved is null)
        {
            return;
        }
        _scrollViewer = resolved;
        _scrollViewer.VerticalScrollBarVisibility = ScrollBarVisibility.Hidden;
        _lastVerticalOffset = _scrollViewer.VerticalOffset;
        _hasInitialOffset = true;
        _scrollViewer.ViewChanged += HandleScrollViewerViewChanged;
        _scrollViewer.SizeChanged += HandleScrollViewerSizeChanged;
        _scrollableHeightToken = _scrollViewer.RegisterPropertyChangedCallback(
            ScrollViewer.ScrollableHeightProperty,
            (_, _) => SyncMetrics());
        SyncMetrics();
    }

    private void UnbindScrollViewer()
    {
        if (_scrollViewer is not null)
        {
            _scrollViewer.ViewChanged -= HandleScrollViewerViewChanged;
            _scrollViewer.SizeChanged -= HandleScrollViewerSizeChanged;
            _scrollViewer.UnregisterPropertyChangedCallback(
                ScrollViewer.ScrollableHeightProperty,
                _scrollableHeightToken);
            _scrollViewer = null;
        }
        _hasInitialOffset = false;
    }

    private static ScrollViewer? FindDescendantScrollViewer(DependencyObject root)
    {
        var count = VisualTreeHelper.GetChildrenCount(root);
        for (var i = 0; i < count; i++)
        {
            var child = VisualTreeHelper.GetChild(root, i);
            if (child is ScrollViewer sv)
            {
                return sv;
            }
            var nested = FindDescendantScrollViewer(child);
            if (nested is not null)
            {
                return nested;
            }
        }
        return null;
    }

    private void HandleScrollViewerSizeChanged(object sender, SizeChangedEventArgs e) =>
        SyncMetrics();

    private void HandleScrollViewerViewChanged(object? sender, ScrollViewerViewChangedEventArgs e)
    {
        if (_scrollViewer is null)
        {
            return;
        }
        var current = _scrollViewer.VerticalOffset;
        var moved = _hasInitialOffset && Math.Abs(current - _lastVerticalOffset) >= 0.5;
        _lastVerticalOffset = current;
        _hasInitialOffset = true;

        var metrics = SyncMetrics();
        if (!metrics.Scrollable)
        {
            return;
        }

        if (moved)
        {
            _scrollVisible = true;
            UpdateVisualState();
            if (!_hovered && !Dragging)
            {
                ScheduleHide();
            }
        }
    }

    private void HandleHostPointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (Dragging || _host is null || _host.Visibility != Visibility.Visible)
        {
            return;
        }
        TryBindScrollViewer();
        var metrics = ComputeMetrics();
        if (!metrics.Scrollable)
        {
            return;
        }

        var point = e.GetCurrentPoint(this).Position;
        var insideEdge =
            point.X >= -2.0 &&
            point.X <= ActualWidth + 4.0 &&
            point.Y >= 0.0 &&
            point.Y <= ActualHeight;

        if (insideEdge)
        {
            if (!_hovered)
            {
                _hovered = true;
                _hideTimer.Stop();
                SyncMetrics();
                UpdateVisualState();
            }
        }
        else if (_hovered && !_railPointerInside)
        {
            _hovered = false;
            UpdateVisualState();
            ScheduleHide();
        }
    }

    private void HandleHostPointerExited(object sender, PointerRoutedEventArgs e)
    {
        var position = e.GetCurrentPoint(this).Position;
        if (Dragging || _railPointerInside || !_hovered ||
            (position.X >= 0 && position.X < ActualWidth && position.Y >= 0 && position.Y < ActualHeight))
        {
            return;
        }
        _hovered = false;
        UpdateVisualState();
        ScheduleHide();
    }

    private void HandleRailPointerEntered(object sender, PointerRoutedEventArgs e)
    {
        _railPointerInside = true;
        _hovered = true;
        _hideTimer.Stop();
        SyncMetrics();
        UpdateVisualState();
    }

    private void HandleRailPointerExited(object sender, PointerRoutedEventArgs e)
    {
        _railPointerInside = false;
        if (!Dragging)
        {
            _hovered = false;
            UpdateVisualState();
            ScheduleHide();
        }
    }

    private void HandleRailPointerPressed(object sender, PointerRoutedEventArgs e)
    {
        var currentPoint = e.GetCurrentPoint(this);
        if (Dragging || !currentPoint.Properties.IsLeftButtonPressed)
        {
            return;
        }
        var metrics = SyncMetrics();
        if (!metrics.Scrollable || !CapturePointer(e.Pointer))
        {
            return;
        }

        e.Handled = true;
        _hideTimer.Stop();
        _dragPointerId = e.Pointer.PointerId;
        _scrollVisible = true;

        var localY = currentPoint.Position.Y;
        var insideThumb =
            localY >= metrics.ThumbTop - 4.0 &&
            localY <= metrics.ThumbTop + metrics.ThumbHeight + 4.0;

        if (insideThumb)
        {
            _grabOffset = localY - metrics.ThumbTop;
        }
        else
        {
            _grabOffset = metrics.ThumbHeight / 2.0;
            ScrollToThumbTop(localY - _grabOffset);
        }

        UpdateVisualState();
    }

    private void HandleRailPointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (_dragPointerId != e.Pointer.PointerId)
        {
            return;
        }
        e.Handled = true;
        var localY = e.GetCurrentPoint(this).Position.Y;
        ScrollToThumbTop(localY - _grabOffset);
    }

    private void HandleRailPointerReleased(object sender, PointerRoutedEventArgs e)
    {
        if (_dragPointerId != e.Pointer.PointerId) return;
        e.Handled = true;
        FinishDrag(e);
        ReleasePointerCapture(e.Pointer);
    }

    private void FinishDrag(PointerRoutedEventArgs e)
    {
        if (_dragPointerId != e.Pointer.PointerId) return;
        _dragPointerId = null;
        var position = e.GetCurrentPoint(this).Position;
        _railPointerInside = e.Pointer.PointerDeviceType == Microsoft.UI.Input.PointerDeviceType.Mouse
            && position.X >= 0 && position.X < ActualWidth && position.Y >= 0 && position.Y < ActualHeight;
        _hovered = _railPointerInside;
        UpdateVisualState();
        if (!_hovered)
        {
            ScheduleHide();
        }
    }

    private void ScrollToThumbTop(double targetThumbTop)
    {
        if (_scrollViewer is null)
        {
            return;
        }
        var metrics = ComputeMetrics();
        if (!metrics.Scrollable || metrics.MaxTravel <= 0.0)
        {
            return;
        }
        var progress = Math.Clamp((targetThumbTop - TrackInset) / metrics.MaxTravel, 0.0, 1.0);
        var targetOffset = progress * metrics.ScrollableHeight;
        _scrollViewer.ChangeView(null, targetOffset, null, disableAnimation: true);
        SyncMetrics();
    }

    private void ScheduleHide()
    {
        _hideTimer.Stop();
        _hideTimer.Start();
    }

    private ScrollMetrics ComputeMetrics()
    {
        if (_scrollViewer is null || _host is null || _host.Visibility != Visibility.Visible)
        {
            return default;
        }

        var scrollableHeight = _scrollViewer.ScrollableHeight;
        var viewportHeight = _scrollViewer.ViewportHeight;
        var railHeight = ActualHeight > 0 ? ActualHeight : _scrollViewer.ActualHeight;
        if (viewportHeight <= 0.0 || scrollableHeight <= 1.0 || railHeight < 28.0)
        {
            return default;
        }

        var extentHeight = viewportHeight + scrollableHeight;
        var trackHeight = Math.Max(0.0, railHeight - (TrackInset * 2.0));
        if (trackHeight < 12.0)
        {
            return default;
        }

        var ratio = Math.Clamp(viewportHeight / Math.Max(1.0, extentHeight), 0.0, 1.0);
        var thumbHeight = Math.Max(MinThumbHeight, Math.Min(trackHeight, trackHeight * ratio));
        var maxTravel = Math.Max(0.0, trackHeight - thumbHeight);
        var progress = Math.Clamp(_scrollViewer.VerticalOffset / scrollableHeight, 0.0, 1.0);
        var thumbTop = TrackInset + (progress * maxTravel);

        return new ScrollMetrics(
            Scrollable: true,
            ScrollableHeight: scrollableHeight,
            TrackHeight: trackHeight,
            MaxTravel: maxTravel,
            ThumbHeight: thumbHeight,
            ThumbTop: thumbTop);
    }

    private ScrollMetrics SyncMetrics()
    {
        var metrics = ComputeMetrics();
        if (!metrics.Scrollable)
        {
            _hideTimer.Stop();
            _scrollVisible = false;
            if (!Dragging)
            {
                _hovered = false;
            }
            UpdateVisualState(scrollable: false);
            return metrics;
        }

        _thumb.Height = metrics.ThumbHeight;
        _thumb.Translation = new Vector3(0f, (float)metrics.ThumbTop, 0f);
        UpdateVisualState(scrollable: true);
        return metrics;
    }

    private void ApplyThemeBrushes()
    {
        var resources = Application.Current.Resources;
        if (resources.TryGetValue("MargentChromeBrush", out var chrome) && chrome is Brush chromeBrush)
        {
            _track.Background = chromeBrush;
        }
        UpdateThumbAppearance();
    }

    private void UpdateThumbAppearance()
    {
        var resources = Application.Current.Resources;
        var brushKey = Dragging ? "MargentInkBrush" : "MargentSecondaryInkBrush";
        if (resources.TryGetValue(brushKey, out var found) && found is Brush brush)
        {
            _thumb.Background = brush;
        }

        var width = Dragging ? DragThumbWidth : _hovered ? HoverThumbWidth : SlimThumbWidth;
        _thumb.Width = width;
        _thumb.CornerRadius = new CornerRadius(width / 2.0);
        _thumb.Opacity = Dragging ? 0.84 : _hovered ? 0.82 : 0.56;
    }

    private void UpdateVisualState(bool? scrollable = null)
    {
        var canScroll = scrollable ?? ComputeMetrics().Scrollable;
        var shown = canScroll && (_scrollVisible || _hovered || Dragging);
        var expanded = canScroll && (_hovered || Dragging);

        UpdateThumbAppearance();
        _track.Opacity = expanded ? 0.72 : 0.0;
        Opacity = shown ? 1.0 : 0.0;
        IsHitTestVisible = shown;
    }
}
