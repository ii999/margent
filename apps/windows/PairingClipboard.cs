using System.Runtime.InteropServices;
using Windows.ApplicationModel.DataTransfer;

namespace Margent;

/// <summary>Copies one-time pairing text without retaining it in Windows clipboard history.</summary>
internal sealed class PairingClipboard
{
    private uint _sequence;

    public bool TryCopy(string payload)
    {
        try
        {
            var data = new DataPackage();
            data.SetText(payload);
            var options = new ClipboardContentOptions { IsAllowedInHistory = false, IsRoamable = false };
            if (!Clipboard.SetContentWithOptions(data, options)) return false;
            _sequence = GetClipboardSequenceNumber();
            return true;
        }
        catch (COMException)
        {
            return false;
        }
    }

    public void ClearIfUnchanged()
    {
        if (_sequence == 0) return;
        var sequence = _sequence;
        _sequence = 0;
        // Hold the clipboard while checking its sequence so we never clear a later copy.
        if (!OpenClipboard(0)) return;
        try
        {
            if (GetClipboardSequenceNumber() == sequence) EmptyClipboard();
        }
        finally
        {
            CloseClipboard();
        }
    }

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll")]
    private static extern bool OpenClipboard(nint window);

    [DllImport("user32.dll")]
    private static extern bool EmptyClipboard();

    [DllImport("user32.dll")]
    private static extern bool CloseClipboard();
}
