import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { fmtDate, short, confirmButton } from "../lib/ui.js";
import { state } from "../lib/state.js";

const STATE_LABEL = { empty: "carpeta vacía", code: "código sin contexto de IA", context: "con contexto de IA" };
const TEMPLATE_LABEL = { lab: "laboratorio", dev: "desarrollo", audio: "audio" };

export async function contextScreen({ render }) {
  const r = await api("GET", `/context?${qs({ workspace: state.workspace })}`);
  const inv = r.inventory;
  const p = r.proposal;
  const msg = h("span", { class: "error", "aria-live": "polite" });
  const tpl = h("select", { "aria-label": "Plantilla de contexto" },
    ...["lab", "dev", "audio"].map((t) => h("option", { value: t, selected: t === inv.template.template }, TEMPLATE_LABEL[t])),
  );
  const init = () =>
    api("POST", "/runs", { workspace: state.workspace, input: `/init ${tpl.value}` }).then(
      (x) => (location.hash = `#/chat/${x.runId}`),
      (e) => (msg.textContent = e.message),
    );
  const act = (action) =>
    api("POST", `/context/${action}`, { workspace: state.workspace }).then(
      (x) => {
        if (x.written.length) alert(`Escrito: ${x.written.join(", ")}`);
        location.reload();
      },
      (e) => (msg.textContent = e.message),
    );

  const facts = [
    ["Estado", STATE_LABEL[inv.state] + (inv.contextHere ? ` (${inv.contextHere})` : "")],
    ["Plantilla sugerida", inv.template.template ? `${TEMPLATE_LABEL[inv.template.template]} · ${inv.template.why}` : inv.template.why],
    ["Archivos", `${inv.files.total} · ${Object.entries(inv.files.byExt).map(([e, n]) => `${e} ${n}`).join(", ")}`],
    ["Git", inv.git ? `${inv.git.branch ?? ""} · ${inv.git.commits} commits · ${inv.origin === "own" ? "tuyo" : inv.origin === "third-party" ? "de terceros" : "autor desconocido"}` : "no es un repo"],
    ["Comandos", inv.manifests.map((m) => `${m.path}: ${Object.keys(m.commands).join(", ") || "—"}`).join(" · ") || "—"],
    ["Contexto heredado", inv.inheritedContext.join(", ") || "—"],
    ["No se abren", inv.doNotOpen.length ? `${inv.doNotOpen.length}: ${short(inv.doNotOpen.join(", "), 300)}` : "—"],
  ];

  const check = r.check
    ? h("div", { class: `panel ${r.check.ok ? "notice" : "warn-notice"}` },
        h("p", { class: r.check.ok ? "ok" : "error" }, `${inv.contextHere}: ${r.check.citations} citas verificadas${r.check.ok ? ", sin problemas" : ""}`),
        ...r.check.problems.map((x) => h("p", { class: "error" }, x)),
        ...r.check.notes.map((x) => h("p", { class: "warn" }, x)),
      )
    : null;

  const proposal = p
    ? h("div", { class: "panel proposal" },
        h("div", { class: "proposal-head" },
          h("p", {}, `${p.mode === "append" ? "Añadir al final de" : "Crear"} `, h("code", {}, p.target), h("span", { class: "muted" }, ` · ${fmtDate(p.createdAt)}`)),
        ),
        p.template.length
          ? h("ul", { class: "plain-list" },
              p.template.map((f) =>
                h("li", {}, h("code", {}, f.path), " ", h("span", { class: f.exists ? "muted" : "ok" }, f.exists ? "ya existe, no se toca" : f.why)),
              ),
            )
          : "",
        p.check ? h("p", { class: p.check.problems.length ? "error" : "ok" }, `Verificación: ${p.check.citations} citas${p.check.problems.length ? ` · ${p.check.problems.join("; ")}` : " correctas"}`) : "",
        p.check?.notes.length ? h("p", { class: "warn" }, p.check.notes.join(" · ")) : "",
        p.review ? h("details", { open: p.review !== "OK", class: "detail-block" }, h("summary", {}, "Revisión por otro modelo"), h("pre", { class: "output-pre" }, p.review)) : "",
        p.text
          ? h("details", { open: true, class: "detail-block" }, h("summary", {}, "Texto propuesto"), h("pre", { class: "output-pre" }, p.text))
          : h("p", { class: "muted" }, "Sin texto todavía: el agente lo está redactando, o falló (mira el chat)."),
        h("div", { class: "row" },
          h("button", { type: "button", class: "primary", onclick: () => act("approve") }, "Aprobar y escribir"),
          confirmButton("Descartar", () => act("reject")),
          msg,
        ),
      )
    : null;

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Proyecto"),
        h("h2", {}, "Contexto"),
        h("p", { class: "muted" }, "Lo que el agente sabe de esta carpeta al empezar. El inventario se hace sin modelo; el borrador lo escribe el agente y nada se escribe sin tu aprobación."),
      ),
    ),
    h("div", { class: "panel" },
      h("table", { class: "detail-table" }, h("tbody", {}, facts.map(([k, v]) => h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, v))))),
    ),
    check,
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Propuesta de /init"),
      proposal ?? h("p", { class: "muted" }, "Ninguna pendiente."),
    ),
    h("section", { class: "section panel" },
      h("h3", { class: "section-title" }, inv.state === "context" ? "Completar el contexto" : "Preparar la carpeta"),
      h("p", { class: "muted" },
        inv.state === "empty"
          ? "Carpeta vacía: aquí se crea un esqueleto con huecos. La entrevista completa está en la terminal (mimi init)."
          : "Abre un chat que lanza /init: el agente lee los archivos clave y deja una propuesta aquí.",
      ),
      h("div", { class: "row" },
        h("label", { class: "inline-label" }, "Plantilla", tpl),
        h("button", { type: "button", class: p ? "ghost" : "primary", onclick: init }, p ? "Volver a lanzar /init" : "Lanzar /init"),
        p ? "" : msg,
      ),
    ),
  );
}
