using Microsoft.Web.WebView2.Core;

namespace Margent;

/// WebView2 sees a WinUI click as a host message. Keep that gesture for one request on the same page.
internal sealed class ReaderMicrophone(TimeProvider clock)
{
    private string? _toolbarSource;
    private long _pressedAt;

    public void RequestFromToolbar(string source)
    {
        _toolbarSource = source;
        _pressedAt = clock.GetTimestamp();
    }

    public void Cancel() => _toolbarSource = null;

    public CoreWebView2PermissionState Permission(string source, bool webGesture, bool authorized)
    {
        var toolbarGesture = _toolbarSource == source && clock.GetElapsedTime(_pressedAt) < TimeSpan.FromSeconds(5);
        Cancel();
        if (!Uri.TryCreate(source, UriKind.Absolute, out var uri)
            || !uri.Fragment.StartsWith("#/read/", StringComparison.Ordinal)
            || !(webGesture || toolbarGesture))
        {
            return CoreWebView2PermissionState.Deny;
        }
        // The reader remembers consent only once the system and WebView2 have opened the microphone.
        return authorized ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Default;
    }
}
