import AppKit

// Writing to the service's standard input after the service has exited must fail
// with an error instead of ending the application with SIGPIPE.
signal(SIGPIPE, SIG_IGN)

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.run()
