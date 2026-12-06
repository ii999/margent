---
sync_commit: a179e25556a2650823c5c46cdab74e2668abd35e
covered_paths:
  - scripts/verify-service.mjs
  - packages/service/src/launch.ts
  - packages/service/src/main.ts
  - packages/service/src/transport.ts
  - packages/service/src/library/
  - packages/protocol/src/routes.ts
  - packages/web/playwright.config.ts
  - packages/web/tests/
state_stores:
  - Disposable Margent installation and library under the user temporary directory
---

# Windows development checks

## Launch

Use Windows 11 x64 with Visual Studio's WinUI application development workload, the Windows SDK, and WebView2. Use the Node.js version range and pnpm version in the workspace's `package.json`. Run these commands from the repository root in PowerShell:

```powershell
pnpm install --frozen-lockfile
pnpm build
node scripts/verify-service.mjs
```

The script starts the built Node service with an empty temporary installation and waits for its listening announcement. It supplies an empty provider configuration and assigns a fresh launch secret on every start.

## Doctor

`pnpm --version` should match the workspace pin. `dotnet --list-sdks` should show the SDK used by your WinUI project. The verification script starts `packages/service/dist/service.mjs` with `packages/web/dist` from the same checkout. The port comes from that child process and only its launch cookie authorizes requests. The first library response must contain zero sources.

## Drive

- **Open the reader.** The script checks that an unauthenticated request is refused and that the authenticated root serves the reader HTML.
- **Import and resume.** The script imports a Markdown file with spaces and Chinese characters in its path, reads the chapter, and saves a reading position. It shuts down and opens the same document in a fresh service to check the saved position.
- **Remove a source.** The script removes the imported document, checks that opening it returns `410`, and repeats that check after a restart. The restarted library must be empty.

Wait for the service announcement after every restart. The port and cookie belong to that instance.

## Evidence

Use the command exit status and service logs alongside the successful import, position readback, and removal checks. Run the shared tests and reader scenarios with both browser engines:

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @margent/web exec playwright install webkit chromium
pnpm --filter @margent/web run test:layout --browser webkit
pnpm --filter @margent/web run test:layout --browser chromium
```

The sandbox integration tests requiring `sandbox-exec` run on macOS. On Windows, directory-link fixtures use junctions. File-link assertions run when the account can create file symlinks. The [Windows implementation plan](windows-implementation-plan.md) tracks native client and installer acceptance.

## Cleanup

The service script closes only the children it started and checks their exit status. It writes service logs to the terminal. It removes the temporary library after success and prints its location after a failure. Playwright retains failure artifacts under `packages/web/test-results/`.
