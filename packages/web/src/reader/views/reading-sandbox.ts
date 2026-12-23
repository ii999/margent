import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant, Scope } from "quickjs-emscripten-core";

export interface Experiment {
  readonly code: string;
  readonly parameters: Record<string, number>;
}

export interface ExecutionResult {
  readonly kind: "success" | "error" | "limit" | "unavailable";
  readonly text: string;
}

// Both the console and the result formatter live inside the guest. The guest receives no
// handles to the worker, the reader, or host functions. Only bounded text comes back.
const OUTPUT_LIMIT = 16_384;
const prelude = `(parameters => {
  globalThis.params = Object.freeze(parameters);
  let output = "";
  function format(value) {
    if (typeof value !== "object" || value === null) return String(value);
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  function log(...args) {
    output += args.map(format).join(" ") + "\\n";
    if (output.length > ${String(OUTPUT_LIMIT)}) throw new RangeError("Output limit reached");
  }
  globalThis.console = Object.freeze({log,info:log,warn:log,error:log});
  return result => {
    if (result instanceof Promise) throw new TypeError("Use a synchronous example");
    if (result !== undefined) log(result);
    return output;
  };
})`;

async function run({ code, parameters }: Experiment): Promise<ExecutionResult> {
  const module = await newQuickJSWASMModuleFromVariant(variant);
  let expired = false;
  const deadline = performance.now() + 1000;
  return Scope.withScope((scope) => {
    const runtime = scope.manage(
      module.newRuntime({
        memoryLimitBytes: 16 * 1024 * 1024,
        maxStackSizeBytes: 512 * 1024,
        interruptHandler: () => {
          if (performance.now() > deadline) expired = true;
          return expired;
        },
      }),
    );
    const context = scope.manage(runtime.newContext());
    const options = { type: "global" } as const;
    const setup = scope.manage(
      context.evalCode(`${prelude}(${JSON.stringify(parameters)})`, "console.js", options),
    );
    if (setup.error) return { kind: "unavailable", text: "" };
    const result = scope.manage(context.evalCode(code, "example.js", options));
    // What the example printed before it failed shows how far it came.
    const output = scope.manage(
      context.callFunction(
        setup.value,
        context.undefined,
        result.error ? context.undefined : result.value,
      ),
    );
    const failure = result.error ?? output.error;
    const reason = failure ? context.getString(failure) : "";
    const text = (output.error ? "" : context.getString(output.value)) + reason;
    if (
      expired ||
      text.length > OUTPUT_LIMIT ||
      /out of memory|Output limit reached/iu.test(reason)
    ) {
      return { kind: "limit", text: "" };
    }
    return { kind: failure ? "error" : "success", text: text.trimEnd() };
  });
}

globalThis.onmessage = (event: MessageEvent<Experiment>) => {
  void run(event.data).then(
    (result) => {
      globalThis.postMessage(result);
    },
    () => {
      globalThis.postMessage({ kind: "unavailable", text: "" } satisfies ExecutionResult);
    },
  );
};
