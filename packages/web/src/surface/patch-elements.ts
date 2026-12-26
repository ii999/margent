export function margin(element: HTMLElement): HTMLElement {
  let wrapper = element.closest(".patch-row");
  if (wrapper === null) {
    wrapper = document.createElement("div");
    wrapper.className = "patch-row";
    const target = element.closest(".rewrite-block") ?? element;
    target.replaceWith(wrapper);
    wrapper.append(target);
  }
  let column = wrapper.querySelector<HTMLElement>(":scope > .patch-margin");
  if (column === null) {
    column = document.createElement("aside");
    column.className = "patch-margin";
    column.dataset["len"] = "0";
    wrapper.append(column);
  }
  return column;
}

export function button(text: string, action: (event: MouseEvent) => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.dataset["len"] = "0";
  element.addEventListener("click", action);
  return element;
}
export function label(text: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = text;
  return element;
}
