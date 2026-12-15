import { h } from "./lib/dom.js";
import { api, qs, captureTokenFromHash, setUnauthorizedHandler } from "./lib/api.js";
import { cleanup, state, setWorkspace } from "./lib/state.js";
import { startScreen, accountsScreen, secretsScreen, usageScreen } from "./views/setup.js";
import { chatScreen } from "./views/chat.js";
import { runsScreen, runScreen } from "./views/runs.js";
import { agentsScreen } from "./views/agents.js";
import { chainsScreen } from "./views/chains.js";
import { workspaceScreen } from "./views/workspace.js";
import { skillsScreen } from "./views/skills.js";
import { ragScreen } from "./views/rag.js";
import { contextScreen } from "./views/context.js";

const main = document.getElementById("main");
const wsSelect = document.getElementById("workspace");
const navLinks = [...document.querySelectorAll(".main-nav a")];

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
        h("p", { class: "eyebrow" }, "Acceso local"),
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
  return r.workspaces.length;
}

wsSelect.addEventListener("change", () => {
  localStorage.setItem("mimi.workspace", wsSelect.value);
  setWorkspace(wsSelect.value);
  route();
});

const NEEDS_WORKSPACE = new Set(["chat", "runs", "agents", "chains", "workspace", "context", "skills", "rag"]);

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
          h("p", { class: "eyebrow" }, "Error"),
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
          h("p", { class: "eyebrow" }, "Conexión"),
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
    started = true;
  }
  route();
}

start();
