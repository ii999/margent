using System.Diagnostics;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;

namespace Margent;

public partial class App : Application
{
    private AppInstance? _instance;
    private MainWindow? _window;

    public App()
    {
#if DEBUG
        if (Environment.GetEnvironmentVariable("MARGENT_WINDOWS_LOG") is { } log && Path.IsPathFullyQualified(log))
        {
            Trace.Listeners.Add(new TextWriterTraceListener(log));
            Trace.AutoFlush = true;
        }
#endif
        UnhandledException += (_, args) => Trace.WriteLine(args.Exception, "Margent");
        Trace.WriteLine("Initializing the Windows application.", "Margent");
        InitializeComponent();
    }

    protected override async void OnLaunched(LaunchActivatedEventArgs args)
    {
        var dataFolder = AppPaths.DataFolder;
        Trace.WriteLine("Registering for Windows activation.", "Margent");
        _instance = AppInstance.FindOrRegisterForKey(AppPaths.InstanceKey(dataFolder));
        if (!_instance.IsCurrent)
        {
            try
            {
                await _instance.RedirectActivationToAsync(AppInstance.GetCurrent().GetActivatedEventArgs());
            }
            finally
            {
                Exit();
            }
            return;
        }

        Trace.WriteLine("Creating the reader window.", "Margent");
        try
        {
            _window = new MainWindow(dataFolder);
            _instance.Activated += (_, _) => _window.DispatcherQueue.TryEnqueue(_window.BringToFront);
            _window.Activate();
            await _window.StartAsync();
        }
        catch (Exception error)
        {
            Trace.WriteLine(error, "Margent startup");
            throw;
        }
    }
}
