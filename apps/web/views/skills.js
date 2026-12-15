import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { confirmButton, emptyState } from "../lib/ui.js";
import { fileEditor } from "../lib/editor.js";
import { state, onLeave } from "../lib/state.js";

export async function skillsScreen({ scope, folder, render }) {
  if (folder) {
    const editor = fileEditor({ kind: "skill", scope, name: folder, workspace: state.workspace }, { onLeave });
    render(
      h("div", { class: "page-head" },
        h("div", { class: "page-head-main" },
          h("h2", {}, folder),
          h("p", { class: "muted" }, scope === "global" ? "~/.mimi/steps" : ".pi/skills"),
        ),
        h("div", { class: "row page-actions" }, h("a", { class: "btn-link", href: "#/skills" }, "← Volver a skills")),
      ),
      h("div", { class: "panel" }, editor.el),
    );
    return;
  }

  const r = await api("GET", `/skills?${qs({ workspace: state.workspace })}`);
  const rows = r.skills.map((s) => {
    const args = h("input", { placeholder: "argumentos", size: 18, "aria-label": `Argumentos para ${s.name}` });
    const msg = h("span", { class: "error", "aria-live": "polite" });
    const run = async () => {
      msg.textContent = "";
      try {
        const x = await api("POST", `/skills/${s.name}/run`, {
          workspace: state.workspace,
          args: args.value.trim() ? args.value.trim().split(/\s+/) : [],
        });
        location.hash = `#/runs/${x.runId}`;
      } catch (e) {
        msg.textContent = e.message;
      }
    };
    return h("tr", {},
      // Library skills are shared by every folder: `mimi skill enable|disable`, not edited from one workspace.
      h("td", {}, s.scope === "library" ? h("strong", {}, s.name) : h("a", { href: `#/skills/${s.scope === "steps" ? "global" : "workspace"}/${s.folder}` }, h("strong", {}, s.name))),
      h("td", {}, h("span", { class: `badge ${s.scope === "steps" ? "" : "soft"}` }, s.scope === "steps" ? "~/.mimi/steps" : s.scope === "library" ? "~/.mimi/skills" : ".pi/skills")),
      h("td", { class: "muted" }, s.description || "—"),
      h("td", {},
        s.run
          ? h("div", { class: "row" }, args, h("button", { type: "button", class: "ghost", onclick: run }, "Ejecutar"), msg)
          : h("span", { class: "muted" }, "sin script"),
      ),
    );
  });

  const proposals = r.proposals.map((p) => {
    const alertRow = h("span", { "aria-live": "polite" });
    const act = (action) => api("POST", `/proposals/${p.folder}/${action}`, { workspace: state.workspace }).then(() => location.reload(), (e) => {
      alertRow.className = "error";
      alertRow.textContent = e.message;
    });
    return h("tr", {},
      h("td", {}, h("strong", {}, p.name)),
      h("td", { class: "muted" }, p.description || "—"),
      h("td", { class: "mono" }, p.run ?? "—"),
      h("td", {}, h("div", { class: "row" },
        h("button", { type: "button", class: "primary", onclick: () => act("approve") }, "Aprobar"),
        confirmButton("Rechazar", () => act("reject")),
        alertRow,
      )),
    );
  });

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("h2", {}, "Skills"),
        h("p", { class: "muted" }, "Un script se ejecuta sin modelo (0 tokens) y queda en el historial, igual que ", h("code", {}, "mimi run"), "."),
      ),
    ),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Disponibles"),
      rows.length
        ? h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table" },
              h("thead", {}, h("tr", {}, ...["Nombre", "Dónde", "Descripción", "Ejecutar"].map((t) => h("th", { scope: "col" }, t)))),
              h("tbody", {}, rows),
            ),
          )
        : emptyState("No hay skills", "No hay skills en .pi/skills ni en ~/.mimi/steps."),
    ),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Propuestas del agente"),
      proposals.length
        ? h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table" },
              h("thead", {}, h("tr", {}, ...["Nombre", "Descripción", "Script", "Acciones"].map((t) => h("th", { scope: "col" }, t)))),
              h("tbody", {}, proposals),
            ),
          )
        : h("p", { class: "muted" }, "Ninguna pendiente."),
    ),
  );
}
