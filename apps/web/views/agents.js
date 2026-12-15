import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { confirmButton } from "../lib/ui.js";
import { modelPicker, newItemForm, pickList } from "../lib/components.js";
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
  const items = r.agents.map((a) => ({
    key: `${a.scope}/${a.name}`,
    href: `#/agents/${a.scope}/${a.name}`,
    name: a.name,
    scope: a.scope,
    about: a.description,
    detail: a.model ? [a.model, ...(a.fallback ?? [])].join(", luego ") : "",
    flags: a.model ? [] : [["sin modelo", "bad"]],
  }));
  const head = (title, sub, ...actions) =>
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" }, h("h2", {}, title), sub ? h("p", { class: "muted" }, sub) : ""),
      h("div", { class: "row page-actions" }, ...actions),
    );
  const newForm = newItemForm({ label: "agente", base: "#/agents" });

  if (!name) {
    render(
      head("Agentes", "Cada agente tiene su prompt, su modelo y sus herramientas. Uno del workspace sustituye al global del mismo nombre.", newForm),
      items.length ? pickList(items, { wide: true }) : h("p", { class: "muted" }, "Sin agentes: crea uno, o los de partida con mimi agents seed."),
    );
    return;
  }

  const ref = { kind: "agent", scope, name, workspace: state.workspace };
  const current = r.agents.find((a) => a.name === name && a.scope === scope);
  const preview = h("div", { class: "preview-panel" }, h("p", { class: "muted" }, "Cargando…"));

  const showPreview = async () => {
    try {
      const p = await api("GET", `/agents/${name}/preview?${qs({ workspace: state.workspace })}`);
      preview.replaceChildren(
        h("div", { class: "preview-meta" },
          metaLine("localOnly", p.localOnly ? "sí: solo modelos locales" : "no"),
          metaLine("Middlewares", p.middlewares ? JSON.stringify(p.middlewares) : "los del workspace o los de por defecto"),
        ),
        h("pre", { class: "output-pre" }, p.appended),
        p.scope !== scope ? h("p", { class: "warn" }, `En este workspace se usa el agente ${p.scope === "global" ? "global" : "del workspace"} con este nombre.`) : "",
      );
    } catch (e) {
      preview.replaceChildren(h("p", { class: "muted" }, e.status === 404 ? "Guárdalo para ver lo que mimi añade." : e.message));
    }
  };

  const editor = fileEditor(ref, { template: AGENT_TEMPLATE, onSaved: () => location.reload(), onLeave });
  const picker = await modelPicker({ name, scope, current, onSaved: () => editor.load(), workspace: () => state.workspace });
  const del = confirmButton("Borrar agente", async () => {
    await api("DELETE", "/files", { ...ref, hash: editor.hash });
    location.hash = "#/agents";
  });

  // What the agent is for, readable before the YAML: description, what it returns, its tools.
  const summary = current
    ? h("div", { class: "agent-summary" },
        h("p", { class: "agent-about" }, current.description ?? h("span", { class: "muted" }, "Sin descripción: añádela en el archivo (description).")),
        current.returns ? h("p", {}, h("span", { class: "muted" }, "Devuelve: "), current.returns) : "",
        current.tools?.length
          ? h("p", { class: "tool-chips" }, h("span", { class: "muted" }, "Herramientas: "), current.tools.map((t) => h("span", { class: "chip mono" }, t)))
          : h("p", { class: "muted" }, "Herramientas: las de Pi por defecto."),
      )
    : h("p", { class: "muted" }, "Agente nuevo: escribe su archivo abajo y guarda.");

  const preamble = h("details", { class: "detail-block" }, h("summary", {}, "Lo que mimi añade a su prompt de sistema"), preview);
  preamble.addEventListener("toggle", () => preamble.open && showPreview(), { once: true });

  render(
    head(name, scope === "global" ? "Global: ~/.mimi/agents" : "De este workspace: .mimi/agents", newForm),
    h("div", { class: "cols" },
      h("aside", { class: "side-panel" }, h("a", { class: "side-back", href: "#/agents" }, "Todos los agentes"), pickList(items, { active: `${scope}/${name}` })),
      h("div", { class: "stack-lg" },
        summary,
        h("section", { class: "section" }, h("h3", { class: "section-title" }, "Modelo"), picker),
        h("section", { class: "section" }, h("h3", { class: "section-title" }, "Archivo del agente"), editor.el),
        preamble,
        h("div", { class: "row" }, del),
      ),
    ),
  );
}

function metaLine(label, value) {
  return h("div", { class: "meta-line" }, h("span", { class: "meta-label" }, label), h("span", { class: "mono" }, value));
}
