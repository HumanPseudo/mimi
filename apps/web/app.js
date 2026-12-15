import { h } from "./lib/dom.js";
import { api, qs, captureTokenFromHash, setUnauthorizedHandler } from "./lib/api.js";
import { cleanup, state, setWorkspace } from "./lib/state.js";
import { startScreen, accountsScreen, secretsScreen, usageScreen } from "./views/setup.js";
import { chatScreen } from "./views/chat.js";
import { runsScreen, runScreen } from "./views/runs.js";
import { agentsScreen } from "./views/agents.js";
import { chainsScreen } from "./views/chains.js";
import { labScreen } from "./views/lab.js";
import { workspaceScreen } from "./views/workspace.js";
import { skillsScreen } from "./views/skills.js";
import { ragScreen } from "./views/rag.js";
import { contextScreen } from "./views/context.js";
import { icon } from "./lib/icons.js";

const main = document.getElementById("main");
const wsSelect = document.getElementById("workspace");
const wsPath = document.getElementById("workspace-path");
const navLinks = [...document.querySelectorAll(".main-nav a")];
const menuToggle = document.getElementById("menu-toggle");
const sidebar = document.getElementById("sidebar");
const attention = document.getElementById("attention");

for (const link of navLinks) link.prepend(icon(link.dataset.icon) ?? "");

// Narrow screens: the sidebar folds into a menu that closes after each choice.
const setMenu = (open) => {
  sidebar.classList.toggle("open", open);
  menuToggle.setAttribute("aria-expanded", String(open));
};
menuToggle.addEventListener("click", () => setMenu(!sidebar.classList.contains("open")));
window.addEventListener("hashchange", () => setMenu(false));

captureTokenFromHash();
setUnauthorizedHandler(() => showLogin());

function render(...kids) {
  main.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ""));
  main.focus({ preventScroll: true });
}

function showLogin() {
  const input = h("input", {
    type: "password",
    placeholder: "token",
    size: 40,
    "aria-label": "Token de acceso",
    autocomplete: "off",
  });
  const submit = () => {
    localStorage.setItem("mimi.token", input.value.trim());
    start();
  };
  input.addEventListener("keydown", (e) => e.key === "Enter" && submit());
  render(
    h("div", { class: "auth-shell" },
      h("div", { class: "panel auth-card" },
        h("h2", {}, "Conectar con mimi"),
        h("p", { class: "muted" }, "Abre el enlace que imprime la API al arrancar (", h("code", {}, "…/#token=…"), "), o pega aquí el token."),
        h("div", { class: "field" },
          h("label", { class: "field-label", htmlFor: "token-input" }, "Token"),
          input,
        ),
        h("div", { class: "row" },
          h("button", { type: "button", class: "primary", onclick: submit }, "Entrar"),
        ),
      ),
    ),
  );
  input.id = "token-input";
  input.focus();
}

async function loadWorkspaces() {
  const r = await api("GET", "/workspaces");
  const saved = localStorage.getItem("mimi.workspace");
  wsSelect.replaceChildren(
    ...r.workspaces.map((w) => h("option", { value: w.id, title: w.path, selected: w.id === saved }, w.name)),
  );
  if (!wsSelect.value && r.workspaces[0]) wsSelect.value = r.workspaces[0].id;
  setWorkspace(wsSelect.value || null);
  showPath();
  return r.workspaces.length;
}

/** The folder under the picker: its last two parts, the whole path on hover. */
function showPath() {
  const path = wsSelect.selectedOptions[0]?.title ?? "";
  wsPath.textContent = path ? `…/${path.split("/").filter(Boolean).slice(-2).join("/")}` : "";
  wsPath.title = path;
}

wsSelect.addEventListener("change", () => {
  localStorage.setItem("mimi.workspace", wsSelect.value);
  setWorkspace(wsSelect.value);
  showPath();
  route();
});

/**
 * What waits for a decision, from any screen: paused chain steps and tool calls
 * asking for approval. Both block an agent, so they stay in sight; the tab title
 * counts them too.
 */
async function refreshAttention() {
  const [p, a] = await Promise.all([
    api("GET", "/chains/pauses").catch(() => ({ pauses: [] })),
    api("GET", "/approvals?status=pending").catch(() => ({ approvals: [] })),
  ]);
  const items = [
    ...p.pauses.map((x) => h("a", { href: "#/chains", class: "attention-item" },
      h("span", { class: "attention-kind" }, "Revisar"),
      h("span", {}, `${x.agent}, en la cadena ${x.chain} (paso ${x.step} de ${x.total})`),
    )),
    ...a.approvals.map((x) => h("a", { href: `#/runs/${x.runId}`, class: "attention-item" },
      h("span", { class: "attention-kind" }, "Aprobar"),
      h("span", {}, `${x.toolName}: ${x.reason ?? "pide permiso"}`),
    )),
  ];
  attention.hidden = !items.length;
  attention.replaceChildren(
    h("p", { class: "attention-title" }, items.length === 1 ? "1 cosa espera tu decisión" : `${items.length} cosas esperan tu decisión`),
    ...items,
  );
  document.title = items.length ? `(${items.length}) mimi` : "mimi";
  menuToggle.textContent = items.length ? `Menú (${items.length})` : "Menú";
}

const NEEDS_WORKSPACE = new Set(["chat", "runs", "agents", "chains", "lab", "workspace", "context", "skills", "rag"]);

async function needsSetup() {
  const [accounts, agents] = await Promise.all([
    api("GET", "/accounts"),
    state.workspace ? api("GET", `/agents?${qs({ workspace: state.workspace })}`) : { agents: [] },
  ]);
  return !accounts.accounts.length || !agents.agents.some((a) => a.name === "default" && a.model);
}

function syncNav(screen) {
  for (const link of navLinks) {
    const linkScreen = link.getAttribute("href").split("/")[1];
    const active = linkScreen === screen;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

async function route() {
  cleanup();
  const raw = location.hash.replace(/^#\/?/, "");
  if (!raw) {
    location.replace((await needsSetup().catch(() => false)) ? "#/start" : "#/chat");
    return;
  }

  const [screen = "chat", a, b] = raw.split("/").map(decodeURIComponent);
  syncNav(screen);

  if (NEEDS_WORKSPACE.has(screen) && !state.workspace) {
    render(
      h("div", { class: "panel empty-state" },
        h("p", { class: "empty-title" }, "Sin workspaces"),
        h("p", { class: "muted" }, "Abre ", h("code", {}, "mimi"), " una vez en una carpeta para registrarla, y recarga."),
      ),
    );
    return;
  }

  const ctx = { render, route };
  try {
    if (screen === "start") await startScreen(ctx);
    else if (screen === "chat") await chatScreen({ ...ctx, runId: a });
    else if (screen === "runs") await (a ? runScreen({ ...ctx, id: a }) : runsScreen(ctx));
    else if (screen === "agents") await agentsScreen({ ...ctx, scope: a, name: b });
    else if (screen === "chains") await chainsScreen({ ...ctx, scope: a, name: b });
    else if (screen === "lab") await labScreen(ctx);
    else if (screen === "workspace") await workspaceScreen({ ...ctx, tab: a });
    else if (screen === "skills") await skillsScreen({ ...ctx, scope: a, folder: b });
    else if (screen === "accounts") await accountsScreen(ctx);
    else if (screen === "usage") await usageScreen({ ...ctx, ym: a });
    else if (screen === "rag") await ragScreen(ctx);
    else if (screen === "context") await contextScreen(ctx);
    else if (screen === "secrets") await secretsScreen(ctx);
    else location.hash = "#/chat";
  } catch (e) {
    if (e.status !== 401) {
      render(
        h("div", { class: "panel error-panel" },
          h("h2", {}, "Algo falló al cargar esta vista"),
          h("p", { class: "error" }, e.message),
          h("div", { class: "row" },
            h("button", { type: "button", class: "ghost", onclick: () => route() }, "Reintentar"),
            h("a", { class: "btn-link", href: "#/chat" }, "Ir al chat"),
          ),
        ),
      );
    }
  }
}

let started = false;
async function start() {
  try {
    await loadWorkspaces();
  } catch (e) {
    if (e && e.status === 401) return; // showLogin is on screen
    render(
      h("div", { class: "auth-shell" },
        h("div", { class: "panel error-panel" },
          h("h2", {}, "No se pudo conectar con mimi"),
          h("p", { class: "error" }, e?.message ?? String(e)),
          h("p", { class: "muted" }, "Comprueba que la API esté corriendo y recarga la página."),
          h("div", { class: "row" },
            h("button", { type: "button", class: "primary", onclick: () => start() }, "Reintentar"),
            h("button", { type: "button", class: "ghost", onclick: () => showLogin() }, "Usar otro token"),
          ),
        ),
      ),
    );
    return;
  }
  if (!started) {
    window.addEventListener("hashchange", route);
    setInterval(() => void refreshAttention(), 4000);
    started = true;
  }
  void refreshAttention();
  needsSetup().then((v) => (document.getElementById("nav-start").hidden = !v), () => {});
  route();
}

start();
