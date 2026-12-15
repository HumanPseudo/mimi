import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { confirmButton } from "../lib/ui.js";
import { fileEditor } from "../lib/editor.js";
import { state, onLeave } from "../lib/state.js";

const WS_TABS = {
  config: { label: ".mimi/config.json", kind: "workspace-config", template: '{\n  "agent": "default"\n}\n', help: "Agente por defecto, localOnly, reasignación de cuentas por proveedor y middlewares." },
  "agents-md": { label: "AGENTS.md", kind: "agents-md", help: "Instrucciones del proyecto. Las escribes tú; Pi las carga en cada sesión." },
  notes: { label: ".mimi/notes.md", kind: "notes", help: "Lo que anota el agente. Selecciona un trozo y promuévelo a AGENTS.md." },
  mcp: { label: ".pi/mcp.json", kind: "mcp", template: '{\n  "mcpServers": {}\n}\n', help: 'Servidores MCP del proyecto. Sin "exposure", mimi los usa en "deferred" (el modelo los busca con tool_search).' },
  "mcp-global": { label: "MCP globales", kind: "mcp", scope: "global", template: '{\n  "mcpServers": {}\n}\n', help: '~/.pi/agent/mcp.json: servidores MCP de todas las carpetas (y de pi). El campo mcp: de un agente limita cuáles ve. En .pi/mcp.json puedes apagar uno en esta carpeta con { "enabled": false }.' },
};

export async function workspaceScreen({ tab = "config", render }) {
  const t = WS_TABS[tab] ?? WS_TABS.config;
  const editor = fileEditor(t.scope === "global" ? { kind: t.kind, scope: "global" } : { kind: t.kind, workspace: state.workspace }, { template: t.template ?? "", onLeave });
  const extra = h("div", { class: "row" });

  if (t.kind === "notes") {
    const msg = h("span", { class: "muted", "aria-live": "polite" });
    extra.append(
      h(
        "button",
        {
          type: "button",
          class: "ghost",
          onclick: async () => {
            const a = editor.area;
            const sel = a.value.slice(a.selectionStart, a.selectionEnd);
            if (!sel.trim()) {
              msg.className = "warn";
              msg.textContent = "Selecciona primero el texto que quieres promover.";
              return;
            }
            try {
              const target = await api("GET", `/files?${qs({ kind: "agents-md", workspace: state.workspace })}`);
              const joined = target.content.replace(/\n*$/, "") + (target.content ? "\n\n" : "") + sel.trim() + "\n";
              await api("PUT", "/files", { kind: "agents-md", workspace: state.workspace, content: joined, hash: target.hash });
              a.value = a.value.slice(0, a.selectionStart) + a.value.slice(a.selectionEnd);
              await editor.save();
              msg.className = "ok";
              msg.textContent = "Añadido a AGENTS.md y quitado de las notas.";
            } catch (e) {
              msg.className = "error";
              msg.textContent = e.message;
            }
          },
        },
        "Promover selección a AGENTS.md",
      ),
      msg,
    );
  }

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("h2", {}, "Workspace"),
        h("p", { class: "muted" }, "Archivos de configuración del workspace activo."),
      ),
    ),
    h("div", { class: "tabs", role: "tablist", "aria-label": "Archivos del workspace" },
      ...Object.entries(WS_TABS).map(([k, v]) =>
        h("a", {
          href: `#/workspace/${k}`,
          class: `tab ${k === tab ? "active" : ""}`,
          role: "tab",
          "aria-selected": k === tab ? "true" : "false",
        }, v.label),
      ),
    ),
    h("p", { class: "muted tab-help" }, t.help),
    h("div", { class: "panel" }, editor.el),
    extra,
  );
}
