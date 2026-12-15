/** Minimal DOM builder. Children can be nested arrays; null/false/"" are skipped. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (["value", "checked", "disabled", "href", "type", "placeholder", "rows", "selected", "title", "open", "name", "id", "colSpan", "rowSpan", "htmlFor", "min", "max", "step", "size", "autocomplete", "spellcheck", "tabIndex"].includes(k)) {
      if (k === "htmlFor") el.htmlFor = v;
      else el[k] = v;
    } else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false || kid === "") continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}
