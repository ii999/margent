import AppKit

// Writing to the service's standard input after the service has exited must fail
// with an error instead of ending the application with SIGPIPE.
signal(SIGPIPE, SIG_IGN)

let application = NSApplication.shared

// The lock comes before the delegate, whose windows read the model settings.
switch SingleInstance.acquire() {
case .acquired:
    let delegate = AppDelegate()
    application.delegate = delegate
    application.run()
case .held:
    SingleInstance.activateRunningCopy()
    exit(EXIT_SUCCESS)
case .failed(let reason):
    SingleInstance.showFailure(reason)
    exit(EXIT_FAILURE)
}
