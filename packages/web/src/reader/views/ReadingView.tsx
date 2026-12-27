import type { ReadingViewBlock } from "@margent/document";
import { createRoot, type Root } from "react-dom/client";
import { Diagram } from "./Diagram.js";
import { RunCode } from "./RunCode.js";
import { Comparison, Difference } from "./Comparison.js";
import { Checklist, Quiz, Layout } from "./Study.js";
import { Plot } from "./Plot.js";
import { Chart } from "./Chart.js";
import type { ViewProps, ViewSession } from "./session.js";

export function ReadingView(props: ViewProps) {
  const { view } = props;
  return (
    <section className="reading-view" aria-label={view.title} data-view-type={view.type}>
      {view.type === "diagram" && <Diagram {...props} view={view} />}
      {view.type === "javascript" && <RunCode {...props} view={view} />}
      {view.type === "quiz" && <Quiz {...props} view={view} />}
      {view.type === "checklist" && <Checklist {...props} view={view} />}
      {"panels" in view && (
        <Layout
          {...props}
          view={view}
          child={(panel, index) =>
            panel.view && (
              <ReadingView {...props} id={`${props.id}.${String(index)}`} view={panel.view} />
            )
          }
        />
      )}
      {view.type === "plot" && <Plot {...props} view={view} />}
      {view.type === "chart" && <Chart {...props} view={view} />}
      {view.type === "compare" && <Comparison {...props} view={view} />}
      {view.type === "diff" && <Difference {...props} view={view} />}
    </section>
  );
}

// The surface owns and replaces its DOM. A custom element ties each React root to its actual
// lifetime, including views in transient popovers and chapters evicted from the scrolling window.
const hosts = new WeakMap<HTMLElement, ViewProps>();
export function viewElement(
  block: ReadingViewBlock,
  session: ViewSession,
  links: boolean,
): HTMLElement {
  const tag = "margent-reading-view";
  if (!customElements.get(tag)) {
    customElements.define(
      tag,
      class extends HTMLElement {
        #root: Root | undefined;
        connectedCallback() {
          const props = hosts.get(this);
          if (!props || this.#root) return;
          this.#root = createRoot(this);
          this.#root.render(<ReadingView {...props} />);
        }
        disconnectedCallback() {
          queueMicrotask(() => {
            if (this.isConnected) return;
            this.#root?.unmount();
            this.#root = undefined;
          });
        }
      },
    );
  }
  const element = document.createElement(tag);
  hosts.set(element, { id: block.id, view: block.view, session, links });
  element.dataset["len"] = String(block.view.title.length);
  element.textContent = block.view.title;
  return element;
}
