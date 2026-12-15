import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { when } from "../lib/ui.js";
import { fileEditor } from "../lib/editor.js";
import { state, onLeave } from "../lib/state.js";

const RAG_TEMPLATE = `{
  "sources": ["refs/**/*.pdf", "notas/**/*.md"],
  "chunk": { "strategy": "markdown-headings", "maxTokens": 800, "overlap": 100 },
  "retrieve": { "mode": "grep", "topK": 8 }
}
`;

export async function ragScreen({ render }) {
  const r = await api("GET", `/rag?${qs({ workspace: state.workspace })}`);
  const st = r.status;
  const msg = h("span", { class: "error", "aria-live": "polite" });
  const index = (full) =>
    api("POST", "/rag/index", { workspace: state.workspace, full }).then(
      (x) => (location.hash = `#/runs/${x.runId}`),
      (e) => (msg.textContent = e.message),
    );

  const status = !r.configured
    ? h("div", { class: "panel notice" },
        h("p", { class: "muted" }, "Esta carpeta no tiene ", h("code", {}, ".mimi/rag.json"), ". Créalo abajo: qué archivos (sources), cómo trocearlos y cómo buscar."),
      )
    : !st.indexed
      ? h("div", { class: "panel notice warn-notice" }, h("p", { class: "warn" }, "Aún no hay índice. Indexa para que el agente pueda buscar en los documentos."))
      : h("div", { class: "panel status-panel" },
          h("div", { class: "status-stats" },
            stat("Archivos", st.files),
            stat("Fragmentos", st.chunks),
            stat("Con embedding", `${st.embedded}${st.embed ? ` (${st.embed})` : ""}`),
            stat("Indexado", when(st.indexedAt)),
          ),
          st.failed.length
            ? h("details", { class: "detail-block" },
                h("summary", { class: "error" }, `${st.failed.length} archivos con error`),
                h("pre", { class: "output-pre" }, st.failed.map((f) => `${f.path}: ${f.error}`).join("\n")),
              )
            : "",
        );

  const q = h("input", { placeholder: "buscar en los documentos…", size: 50, "aria-label": "Consulta de búsqueda" });
  const mode = h("select", { "aria-label": "Modo de búsqueda" },
    h("option", { value: "" }, "modo de rag.json"),
    ...["grep", "vector", "hybrid"].map((m) => h("option", { value: m }, m)),
  );
  const results = h("div", { class: "search-results" });
  const search = async () => {
    if (!q.value.trim()) return;
    try {
      const x = await api("GET", `/rag/search?${qs({ workspace: state.workspace, q: q.value, mode: mode.value })}`);
      results.replaceChildren(
        h("p", { class: "muted" }, `${x.hits.length} resultados · ${x.mode}`, x.note ? h("span", { class: "warn" }, ` · ${x.note}`) : ""),
        ...x.hits.map((hit, i) =>
          h("details", { class: "panel detail-block", open: i === 0 },
            h("summary", {}, h("span", { class: "mono" }, `[${i + 1}] ${hit.citation}`), " ", h("span", { class: "muted small" }, hit.score.toFixed(3))),
            h("pre", { class: "output-pre" }, hit.text),
          ),
        ),
      );
    } catch (e) {
      results.replaceChildren(h("p", { class: "error" }, e.data.error === "rag_not_indexed" ? "Aún no hay índice: pulsa Indexar." : e.message));
    }
  };
  q.addEventListener("keydown", (e) => e.key === "Enter" && search());

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("h2", {}, "Documentos"),
        h("p", { class: "muted" }, "El agente busca aquí con la herramienta search y cita archivo y página. Indexar solo procesa lo que cambió."),
      ),
    ),
    status,
    r.configured
      ? h("div", { class: "row section-actions" },
          h("button", { type: "button", class: "primary", onclick: () => index(false) }, "Indexar"),
          h("button", { type: "button", class: "ghost", onclick: () => index(true) }, "Reindexar todo"),
          msg,
        )
      : "",
    r.configured
      ? h("section", { class: "section" },
          h("h3", { class: "section-title" }, "Buscar"),
          h("p", { class: "muted small" }, "Prueba la recuperación sin pasar por el modelo (en modo grep)."),
          h("div", { class: "row search-row" }, q, mode, h("button", { type: "button", class: "ghost", onclick: search }, "Buscar")),
          results,
        )
      : "",
    // Without a config the file is the only way in, so it starts open.
    h("details", { class: "section panel detail-block", open: !r.configured },
      h("summary", {}, r.configured ? "Editar el archivo a mano" : "Crear la configuración"),
      h("p", { class: "muted small" }, h("code", {}, ".mimi/rag.json"), ": qué archivos entran, cómo se trocean y cómo se busca."),
      fileEditor({ kind: "rag", workspace: state.workspace }, { template: RAG_TEMPLATE, onSaved: () => setTimeout(() => location.reload(), 300), onLeave }).el,
    ),
  );
}

function stat(label, value) {
  return h("div", { class: "stat" },
    h("span", { class: "stat-label" }, label),
    h("span", { class: "stat-value" }, String(value)),
  );
}
