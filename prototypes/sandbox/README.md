# Verification sandbox on macOS

The service verifies a rewritten code listing by compiling and running it with the toolchains installed on the reader's computer. [M9 in the implementation plan](../../docs/implementation-plan.md#m9-standing-rewrite-rules) requires that such a verification process can read the installation directories of the detected toolchain and a temporary directory, can write only to the temporary directory, and is denied the rest of the home directory, the library folder, and the network. Each process also has limits on running time, memory, the number of processes, and output size.

This prototype answers whether `sandbox-exec` with a generated SBPL profile meets those requirements for an unsigned child process that a Node.js program starts, on macOS 27.2 (build 26B123) on Apple silicon with Xcode 27.2. The results below were recorded on 2026-11-12 and 2026-11-13; the complete output of the last run, with the home directory's user name replaced by `<name>`, is in [output.txt](output.txt).

## Running the check

From the repository root, with Node.js 22.19 or later (the files are TypeScript run through Node.js type stripping, with no dependencies):

```sh
node prototypes/sandbox/check.ts
```

Add `--keep` to leave the work directory with the generated profiles, sources, and binaries in place; its path is printed on the first lines. The exit status is 0 when every expectation holds.

The check creates all of its files under a new directory from `mkdtemp` in the system temporary directory and removes that directory at the end. It only reads `~/.zshrc` and lists the home directory. The outside-host and DNS probes need network access for their controls, which run outside the sandbox.

| File | Contents |
| --- | --- |
| [profile.ts](profile.ts) | `buildProfile({ tempDir, toolchainRoots, toolchainLinks })`, which returns the SBPL profile text. |
| [toolchains.ts](toolchains.ts) | Detection of clang, node, python3, rustc, go, and swiftc, and of the directories, symbolic links, and environment each one needs. |
| [runner.ts](runner.ts) | `runSandboxed(command, args, options)`, which starts the command under `sandbox-exec` and applies the limits. |
| [probe.mjs](probe.mjs) | Attempts one network, read, or write operation and reports the result as a JSON line. |
| [check.ts](check.ts) | The check: toolchain runs, denial probes with controls, and limit demonstrations. |

## Status of sandbox-exec

`/usr/bin/sandbox-exec` is present and enforces profiles on macOS 27.2. Its manual page marks it as deprecated, as does `sandbox_init(3)`, and the profiles in `/System/Library/Sandbox/Profiles` state that they are Apple System Private Interface that may change without notice. The profile here imports one of them, `system.sb`, for the rules every process needs (dyld, libSystem, `/dev/null`, `/dev/urandom`, logging, and a short list of mach services). No public replacement exists for confining an arbitrary child process: App Sandbox applies to signed applications through entitlements and cannot be given to a compiler that the reader installed.

`sandbox-exec` needs no signing, entitlement, or privilege. The service starts it as an ordinary child process, and it applies the profile to itself before it executes the command, so every descendant inherits the sandbox.

## The profile

The profile is generated per run, because the temporary directory and the toolchain paths vary. Its rules are:

- `(deny default)`, then `(import "system.sb")`. Everything the rules below do not allow is denied, including every socket operation except the syslog socket that `system.sb` permits.
- Process creation: `process-fork`, `signal` to processes in the same sandbox, and `sysctl-read`.
- Read, map as executable, and execute (`file-read* file-map-executable process-exec`) under the system directories `/System`, `/usr`, `/bin`, `/sbin`, `/private/etc`, `/private/var/db/timezone`, `/private/var/select`, `/Library/Apple`, and `/Library/Preferences/Logging`, and under each installation directory of the toolchain.
- Read and write everything (`file-read* file-write*`), map, and execute under the temporary directory, so that a compiled program can run.
- `file-read-metadata` on the ancestors of those directories and on the symbolic links on the way to them. Each entry is a literal path, so a process can resolve `/Users/<name>/.local/share/fnm/...` but cannot list `/Users/<name>` or read the attributes of anything else in it.

The installation directories come from [toolchains.ts](toolchains.ts):

| Toolchain | Directories allowed on this computer | How they are found |
| --- | --- | --- |
| clang, swiftc | `/Applications/Xcode.app` | `xcode-select -p`, widened to the `.app` bundle. |
| node | `~/.local/share/fnm/node-versions/v24.19.0/installation` | The parent of the `bin` directory of the resolved executable. |
| python3 | `~/.venvs/python312` and `~/.local/share/uv/python/cpython-3.12.13-macos-aarch64-none` | `sys.prefix` and `sys.base_prefix`, since a virtual environment lives apart from its interpreter. |
| rustc | `/opt/homebrew/Cellar/rust/1.99.1`, the `llvm`, `z3`, and `zstd` kegs, and Xcode | `rustc --print sysroot`, plus the non-system libraries found by following `otool -L` transitively, plus Xcode for the linker. |
| go | Not installed on this computer. | `go env GOROOT` plus Xcode for cgo; untested. |

Symbolic links matter because the sandbox checks each link it follows. The Python executable in the virtual environment reaches the interpreter through three links, and `rustc` loads `libLLVM` through `/opt/homebrew/opt/llvm`; without `file-read-metadata` on those links, `execvp` fails with `Operation not permitted`.

The sandboxed process gets a fixed environment: `HOME` and `TMPDIR` point at the temporary directory, `PATH` holds the toolchain's `bin` directory followed by `/usr/bin:/bin`, and toolchain-specific variables such as `SDKROOT` and `PYTHONDONTWRITEBYTECODE` are added.

### Xcode tools run without xcrun

The `/usr/bin/clang` and `/usr/bin/swiftc` shims call `xcrun`, which does not work well inside the sandbox. It writes a cache file in the per-user temporary directory from `confstr(_CS_DARWIN_USER_TEMP_DIR)` rather than in `TMPDIR` (the `xcrun_db` variable moves it), and it reports that the Xcode license has not been accepted unless the profile allows reading `/Library/Preferences/com.apple.dt.Xcode.plist`. With both in place, a cold cache makes `xcrun` start `xcodebuild`, which takes about a second and prints a `DVTFilePathFSEvents` warning that would end up in the diagnostics of every verification.

The service therefore resolves the tools outside the sandbox with `xcrun --find` and `xcrun --show-sdk-path`, executes the binary in the active toolchain directly, and sets `SDKROOT`. It puts the toolchain's `bin` directory on `PATH`, so the `cc` that `rustc` (and `go` with cgo) invokes as its linker is the real clang as well.

## Results

All five installed toolchains compiled and ran their program inside the sandbox, and every denied action failed while the same action succeeded outside the sandbox. Go is not installed on this computer and was recorded as absent.

### Toolchains

| Language | Toolchain | Steps inside the sandbox | Result |
| --- | --- | --- | --- |
| C | Apple clang 21.0.0 (clang-2100.4.1.1) | `clang -O1 -o hello-c hello.c`, then `./hello-c` | Both exit 0; prints `hello from C, 42`. |
| JavaScript | Node.js 24.19.0 | `node hello.js` | Exit 0; prints `hello from JavaScript, 42`. |
| Python | CPython 3.12.13 (uv-managed, in a virtual environment) | `python3 hello.py` | Exit 0; prints `hello from Python, 42`. |
| Rust | rustc 1.99.1 (Homebrew) | `rustc -O -o hello-rs hello.rs`, then `./hello-rs` | Both exit 0; prints `hello from Rust, 42`. |
| Swift | Apple Swift 6.4.2 | `swiftc -module-cache-path <tmp>/module-cache -o hello-swift hello.swift`, then `./hello-swift` | Both exit 0; prints `hello from Swift, 42`. |
| Go | absent | — | — |

Compilation took 50 to 350 ms across runs. The first execution of a freshly linked binary took anywhere from 30 ms to 3 s (the C program in one run); the cause was not established, possibly the system's assessment of a new executable, but a time limit has to allow for it.

`swiftc` needs `-module-cache-path` inside the temporary directory; without it the module cache would go to the per-user cache directory, which the profile does not allow.

### Denied actions

The probes ran with the JavaScript profile, using `node probe.mjs` inside the sandbox and the same command outside it as a control. The profiles of the other toolchains differ only in their installation directories, so the same rules deny these actions there; the probes were not repeated under them.

| Attempt | Outside the sandbox | Inside the sandbox |
| --- | --- | --- |
| TCP connection to 1.1.1.1:443 | connected | `connect EPERM 1.1.1.1:443` |
| TCP connection to a listener on 127.0.0.1 | connected | `connect EPERM 127.0.0.1:<port>` |
| DNS lookup of example.com through `getaddrinfo` | resolved | `getaddrinfo ENOTFOUND example.com` |
| DNS query for example.com sent directly to the configured nameserver (c-ares) | resolved | `queryA ECONNREFUSED example.com` |
| Read of `~/.zshrc` | read 6278 bytes | `EPERM: operation not permitted, open '/Users/<name>/.zshrc'` |
| Listing of the home directory | listed 72 entries | `EPERM: operation not permitted, scandir '/Users/<name>'` |
| Read of `library/sources/book.md` in a stand-in library folder next to the temporary directory | read 24 bytes | `EPERM: operation not permitted, open '.../library/sources/book.md'` |
| Listing of the stand-in library folder | listed 1 entry | `EPERM: operation not permitted, scandir '.../library'` |
| Write of `outside/escape.txt` next to the temporary directory | wrote a control file | `EPERM: operation not permitted, open '.../outside/escape.txt'`; no file was created |
| `/bin/cat ~/.zshrc` | — | `cat: /Users/<name>/.zshrc: Operation not permitted` |
| `/bin/cat` of the stand-in library file | — | `Operation not permitted` |

The stand-in library folder and the write target sit in the same `mkdtemp` directory as the sandbox's temporary directory, so the denials show that the allowance covers the temporary directory itself and nothing beside it. The `getaddrinfo` lookup fails because the sandbox denies the mach lookup of `com.apple.SystemConfiguration.DNSConfiguration` (recorded by `sandboxd` in the unified log); the direct query fails with `ECONNREFUSED` from c-ares. TCP connections fail at `connect` with `EPERM`, the error the sandbox returns. The controls resolved and connected through a proxy on this computer, which is why their addresses fall in 198.18.0.0/15; that does not affect the sandboxed results.

### Limits

| Limit | Mechanism | Demonstration | Result |
| --- | --- | --- | --- |
| Running time | The parent starts `sandbox-exec` as the leader of a new process group (`detached: true`) and sends `SIGKILL` to the group at the deadline. | `bash -c '/bin/sleep 600 & while :; do :; done'` with a 2000 ms limit | Killed after 2000 ms; the background `sleep` was gone as well. |
| Output size | The parent counts the bytes on stdout and stderr, keeps those up to the cap, and kills the group when the cap is exceeded. | `/usr/bin/yes` with a 64 KiB cap | Killed after 25 ms with 65536 bytes kept. |
| Memory | The parent samples the resident size of the group every 100 ms with `ps` and kills the group above the cap. | Node.js allocating 32 MiB buffers in a loop with a 256 MiB cap | Killed after 138 ms at a resident size of 1320 MiB. |
| Processes | `RLIMIT_NPROC`, set with `ulimit -u` in a bash wrapper before `sandbox-exec`, to the user's current process count plus the allowance. | Python calling `fork()` in a loop with an allowance of 32 | `fork` failed with `[Errno 35] Resource temporarily unavailable` after 52 children. |
| File size | `RLIMIT_FSIZE`, set with `ulimit -f` in the same wrapper. | `head -c 4194304 /dev/zero > big.bin` with a 1 MiB limit | `head` received `SIGXFSZ`; the file stopped at 1048576 bytes. |

Memory has no kernel-enforced limit for an ordinary process on this macOS version: `setrlimit` rejects `RLIMIT_AS`, `RLIMIT_DATA`, and `RLIMIT_RSS` with `EINVAL`, and `ulimit -v` reports `cannot modify limit: Invalid argument`. Sampling therefore bounds memory only loosely; a program that allocates quickly overshoots the cap by the amount it allocates between two samples, here by about 1060 MiB.

`RLIMIT_NPROC` is compared with the number of processes the whole user runs, which is why the wrapper adds the allowance to the current count. The limit stops a fork loop, but the number of forks that succeed moves with the processes other programs start and end in the meantime (52 against an allowance of 32 in this run).

A process that calls `setsid()` leaves the process group, so the group kill at the deadline misses it. The check demonstrates this with a Python child that calls `setsid()` and sleeps: it was still alive after the timeout killed the group, and the check killed it by its process ID. Such a process stays inside the sandbox, so it can still only use the processor and write to the temporary directory, but the time limit no longer ends it.

## Verdict

`sandbox-exec` with the generated profile is fit for M9 on macOS 27.2. It confines the reader's installed C, JavaScript, Python, Rust, and Swift toolchains to their installation directories and the temporary directory, denies the home directory, a library folder, writes elsewhere, and all network access including loopback and DNS, and needs no signing or privilege. The time, output, process, and file-size limits work as described. Three properties need attention in M9 rather than ruling the mechanism out: the memory limit is a sampled bound, the process limit is relative to the user's total, and a process that calls `setsid()` escapes the time limit.

## Open questions

- **Withdrawal of sandbox-exec.** The command is deprecated and the imported `system.sb` is private interface. A future macOS may remove or change either; the narrow sandbox interface and the capability report described under Risks in the implementation plan cover that case. The profile could also be inlined without `system.sb` at the cost of maintaining its rules.
- **Processes that leave the group.** Ending every process of a run needs another way to find them, such as tracking every descendant as it starts, giving each run its own user, or scanning for processes whose working directory or open files lie in the run's temporary directory. None of these was tried.
- **Hard memory limit.** The only per-process memory limits on macOS are private interfaces (jetsam limits through `posix_spawnattr`), which were not tried. Sampling more often narrows the overshoot at the cost of starting `ps` more often.
- **The service process itself.** The check ran from an unsandboxed Node.js process started by a developer tool. Whether the same works from the signed and notarized service as it ships was not tested. If the service itself ran under App Sandbox, applying a second profile is expected to fail.
- **Go and other installations.** Go was absent, so its detection (GOROOT plus Xcode, with `GOPROXY=off` and the caches in the temporary directory) is untested. Toolchains installed in other layouts, such as rustup under `~/.rustup` and `~/.cargo`, pyenv, or Homebrew Python, should be added to the check when available.
- **Standard output as an inherited socket.** When `sandbox-exec` was started from a shell whose standard output was a socket owned by another program, the sandboxed clang exited with status 1 and no message; with standard output redirected to a pipe or `/dev/null`, and with the pipes that `runSandboxed` creates, it succeeded. The cause was not established.
- **Readable system locations.** The profile allows reading all of `/usr`, which includes `/usr/local`, and all of `/private/etc`. Neither holds the reader's documents, but software installed under `/usr/local` may keep configuration there.
- **Disk use.** `RLIMIT_FSIZE` caps each file, but nothing caps the total size written to the temporary directory.
