// 20×20 stroke icons for the navigation: plain shapes, drawn in currentColor.
const PATHS = {
  start: "M4 10h12M11 5l5 5-5 5",
  chat: "M4 5h12v8H9l-4 3v-3H4z",
  chains: "M8 7H6a3 3 0 0 0 0 6h2M12 7h2a3 3 0 0 1 0 6h-2M7 10h6",
  lab: "M8 3h4M9 3v5l-5 8h12l-5-8V3M6.5 12h7",
  runs: "M10 5v5l3 2M3.5 10a6.5 6.5 0 1 0 2-4.7M3 4v3h3",
  agents: "M10 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c.8-3 3.2-5 6-5s5.2 2 6 5",
  context: "M5 3h7l3 3v11H5zM12 3v3h3M8 10h4M8 13h4",
  docs: "M9 15a6 6 0 1 1 4.2-1.8L17 17",
  skills: "M11 3 5 11h5l-1 6 6-8h-5z",
  files: "M3 6h5l2 2h7v8H3zM3 6V4h5",
  accounts: "M3 6h14v9H3zM3 9h14M6 13h3",
  usage: "M4 16V9M8 16V5M12 16v-6M16 16V7",
  secrets: "M6 9V7a4 4 0 0 1 8 0v2M5 9h10v8H5zM10 12v2",
};

export function icon(name) {
  const d = PATHS[name];
  if (!d) return null;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
