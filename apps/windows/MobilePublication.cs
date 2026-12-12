using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace Margent;

/// Windows Network List Manager identifies private interfaces independently of the IP range.
internal static class PrivateNetworks
{
    [ComImport, Guid("DCB00005-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface INetworkConnection
    {
        [return: MarshalAs(UnmanagedType.IDispatch)] object GetNetwork();
        [return: MarshalAs(UnmanagedType.VariantBool)] bool GetIsConnectedToInternet();
        [return: MarshalAs(UnmanagedType.VariantBool)] bool GetIsConnected();
        int GetConnectivity();
        Guid GetConnectionId();
        Guid GetAdapterId();
    }

    public static Dictionary<string, int> Addresses()
    {
        var result = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var clsid = new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B");
            dynamic manager = Activator.CreateInstance(Type.GetTypeFromCLSID(clsid, throwOnError: true)!)!;
            var adapters = new HashSet<Guid>();
            foreach (INetworkConnection connection in manager.GetNetworkConnections())
            {
                dynamic network = connection.GetNetwork();
                if ((int)network.GetCategory() == 1) adapters.Add(connection.GetAdapterId());
            }

            foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (adapter.OperationalStatus != OperationalStatus.Up
                    || adapter.NetworkInterfaceType is not (NetworkInterfaceType.Wireless80211 or NetworkInterfaceType.Ethernet)
                    || !Guid.TryParse(adapter.Id, out var id) || !adapters.Contains(id)) continue;
                var properties = adapter.GetIPProperties();
                foreach (var item in properties.UnicastAddresses)
                {
                    var index = item.Address.AddressFamily == AddressFamily.InterNetwork
                        ? properties.GetIPv4Properties()?.Index : properties.GetIPv6Properties()?.Index;
                    if (index is > 0) result[item.Address.ToString()] = index.Value;
                }
            }
        }
        catch (Exception error) when (error is COMException or NetworkInformationException or UnauthorizedAccessException
            or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException or InvalidCastException)
        {
            Trace.WriteLine($"Cannot determine private interfaces ({error.GetType().Name}).", "Margent discovery");
            result.Clear();
        }
        return result;
    }
}

/// The service event reader owns DNS-SD registration and withdraws it even on child exit.
internal sealed class MobilePublication
{
    private const uint RequestPending = 9506;
    private static readonly Completion Callback = Complete;
    private Request? _active;
    private CancellationTokenSource? _stop;
    private Task _registering = Task.CompletedTask;

    [StructLayout(LayoutKind.Sequential)]
    private struct Request
    {
        public uint Version;
        public uint InterfaceIndex;
        public nint Instance;
        public nint Callback;
        public nint Context;
        public nint Credentials;
        public int UnicastEnabled;
    }

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    private delegate void Completion(uint status, nint context, nint instance);

    [DllImport("dnsapi.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern nint DnsServiceConstructInstance(string service, string host, byte[]? ipv4, byte[]? ipv6,
        ushort port, ushort priority, ushort weight, uint propertyCount, nint keys, nint values);
    [DllImport("dnsapi.dll", ExactSpelling = true)]
    private static extern uint DnsServiceRegister(ref Request request, nint cancel);
    [DllImport("dnsapi.dll", ExactSpelling = true)]
    private static extern uint DnsServiceDeRegister(ref Request request, nint cancel);
    [DllImport("dnsapi.dll", ExactSpelling = true)]
    private static extern void DnsServiceFreeInstance(nint instance);

    private static void Complete(uint status, nint context, nint instance)
    {
        if (instance != 0) DnsServiceFreeInstance(instance);
        var handle = GCHandle.FromIntPtr(context);
        var pending = (TaskCompletionSource<uint>)handle.Target!;
        handle.Free();
        pending.TrySetResult(status);
    }

    private static Task<uint> Submit(Request request, bool register)
    {
        var pending = new TaskCompletionSource<uint>(TaskCreationOptions.RunContinuationsAsynchronously);
        var handle = GCHandle.Alloc(pending);
        request.Context = GCHandle.ToIntPtr(handle);
        uint status = register ? DnsServiceRegister(ref request, 0) : DnsServiceDeRegister(ref request, 0);
        if (status == RequestPending) return pending.Task;
        handle.Free();
        return Task.FromResult(status);
    }

    public void Start(string name, string address, ushort port)
    {
        _stop = new CancellationTokenSource();
        _registering = RegisterUntilReadyAsync(name, address, port, _stop.Token);
    }

    private async Task RegisterUntilReadyAsync(string name, string address, ushort port, CancellationToken token)
    {
        for (var delay = 1; !token.IsCancellationRequested; delay = Math.Min(delay * 2, 30))
        {
            try
            {
                await RegisterAsync(name, address, port);
                if (_active is not null) return;
            }
            catch (SocketException error)
            {
                Trace.WriteLine($"Unable to resolve the local hostname ({error.SocketErrorCode}).", "Margent discovery");
            }
            Trace.WriteLine($"Retrying mobile discovery in {delay} seconds.", "Margent discovery");
            await Task.Delay(TimeSpan.FromSeconds(delay), token);
        }
    }

    private async Task RegisterAsync(string name, string address, ushort port)
    {
        if (!PrivateNetworks.Addresses().TryGetValue(address, out var index)) return;
        var bytes = IPAddress.Parse(address).GetAddressBytes();
        var instance = DnsServiceConstructInstance(name + "._margent._tcp.local", Dns.GetHostName() + ".local",
            bytes.Length == 4 ? bytes : null, bytes.Length == 16 ? bytes : null, port, 0, 0, 0, 0, 0);
        if (instance == 0)
        {
            Trace.WriteLine("Cannot construct service registration.", "Margent discovery");
            return;
        }
        var request = new Request
        {
            Version = 1,
            InterfaceIndex = (uint)index,
            Instance = instance,
            Callback = Marshal.GetFunctionPointerForDelegate(Callback),
        };
        var status = await Submit(request, register: true);
        if (status == 0) _active = request;
        else
        {
            DnsServiceFreeInstance(instance);
            Trace.WriteLine($"Service registration failed ({status}).", "Margent discovery");
        }
    }

    public async Task StopAsync()
    {
        if (_stop is not null)
        {
            _stop.Cancel();
            try { await _registering; }
            catch (OperationCanceledException) when (_stop.IsCancellationRequested) { }
            _stop.Dispose();
            _stop = null;
        }
        if (_active is not { } request) return;
        _active = null;
        var status = await Submit(request, register: false);
        DnsServiceFreeInstance(request.Instance);
        if (status != 0) Trace.WriteLine($"Service withdrawal failed ({status}).", "Margent discovery");
    }
}
