import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { confirmButton } from "../lib/ui.js";
import { modelPicker } from "../lib/components.js";
import { fileEditor } from "../lib/editor.js";
import { state, onLeave } from "../lib/state.js";

const AGENT_TEMPLATE = `---
description: Qué hace este agente
model: cuenta/modelo
fallback: []
---
Prompt del agente.
`;

export async function agentsScreen({ scope, name, render }) {
  const r = await api("GET", `/agents?${qs({ workspace: state.workspace })}`);
  const newName = h("input", { placeholder: "nombre", size: 14, "aria-label": "Nombre del nuevo agente" });
  const newScope = h("select", { "aria-label": "Ámbito del nuevo agente" },
    h("option", { value: "workspace" }, "este workspace"),
    h("option", { value: "global" }, "global (~/.mimi)"),
  );

  const side = h("aside", { class: "side-panel panel" },
    h("div", { class: "side-panel-head" },
      h("h3", { class: "side-title" }, "Agentes"),
      h("p", { class: "muted small" }, "Workspace y globales."),
    ),
    h("ul", { class: "list nav-list" },
      r.agents.map((a) =>
        h("li", {},
          h("a", {
            href: `#/agents/${a.scope}/${a.name}`,
            class: `nav-list-link ${a.name === name && a.scope === scope ? "active" : ""}`,
          },
            h("span", { class: "nav-list-name" }, a.name),
            h("span", { class: `badge ${a.scope === "global" ? "" : "soft"}` }, a.scope === "global" ? "global" : "ws"),
          ),
        ),
      ),
    ),
    h("div", { class: "side-panel-section" },
      h("h4", { class: "subsection-title" }, "Nuevo agente"),
      h("div", { class: "stack" },
        newName,
        newScope,
        h("button", { type: "button", class: "ghost", onclick: () => newName.value && (location.hash = `#/agents/${newScope.value}/${newName.value}`) }, "Crear"),
      ),
      h("p", { class: "muted small" }, "Uno del workspace sustituye entero al global del mismo nombre."),
    ),
  );

  if (!name) {
    render(
      h("div", { class: "page-head" },
        h("div", { class: "page-head-main" },
          h("p", { class: "eyebrow" }, "Configuración"),
          h("h2", {}, "Agentes"),
          h("p", { class: "muted" }, "Define prompts, modelos y fallback por agente."),
        ),
      ),
      h("div", { class: "cols" }, side, h("div", { class: "panel empty-select" }, h("p", { class: "muted" }, "Elige un agente de la lista o crea uno nuevo."))),
    );
    return;
  }

  const ref = { kind: "agent", scope, name, workspace: state.workspace };
  const preview = h("div", { class: "panel preview-panel" }, h("p", { class: "muted" }, "Cargando vista previa…"));

  const showPreview = async () => {
    try {
      const p = await api("GET", `/agents/${name}/preview?${qs({ workspace: state.workspace })}`);
      preview.replaceChildren(
        h("div", { class: "preview-meta" },
          metaLine("Modelo", p.model ?? "—"),
          metaLine("Fallback", p.fallback.join(", ") || "—"),
          metaLine("localOnly", p.localOnly ? "sí" : "no"),
          metaLine("Middlewares", p.middlewares ? JSON.stringify(p.middlewares) : "los del workspace o los de por defecto"),
        ),
        h("h4", { class: "subsection-title" }, "Lo que mimi añade al prompt de sistema de Pi"),
        h("pre", { class: "output-pre" }, p.appended),
        p.scope !== scope
          ? h("p", { class: "warn" }, `En este workspace se usa el agente ${p.scope === "global" ? "global" : "del workspace"} con este nombre.`)
          : "",
      );
    } catch (e) {
      preview.replaceChildren(h("p", { class: "muted" }, e.status === 404 ? "Guárdalo para ver la vista previa." : e.message));
    }
  };

  const editor = fileEditor(ref, { template: AGENT_TEMPLATE, onSaved: showPreview, onLeave });
  const current = r.agents.find((a) => a.name === name && a.scope === scope);
  const picker = await modelPicker({ name, scope, current, onSaved: () => { editor.load(); showPreview(); }, workspace: () => state.workspace });
  const del = confirmButton("Borrar agente", async () => {
    await api("DELETE", "/files", { ...ref, hash: editor.hash });
    location.hash = "#/agents";
  });

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Configuración"),
        h("h2", {}, `Agente ${name}`),
        h("p", { class: "muted" }, scope === "global" ? "~/.mimi/agents" : ".mimi/agents"),
      ),
      h("div", { class: "row page-actions" }, h("span", { class: `badge ${scope === "global" ? "" : "soft"}` }, scope === "global" ? "global" : "workspace")),
    ),
    h("div", { class: "cols" },
      side,
      h("div", { class: "stack-lg" },
        picker,
        h("section", { class: "section" }, h("h3", { class: "section-title" }, "Archivo del agente"), editor.el, h("div", { class: "row" }, del)),
        h("section", { class: "section" }, h("h3", { class: "section-title" }, "Vista previa"), preview),
      ),
    ),
  );
  showPreview();
}

function metaLine(label, value) {
  return h("div", { class: "meta-line" }, h("span", { class: "meta-label" }, label), h("span", { class: "mono" }, value));
}
