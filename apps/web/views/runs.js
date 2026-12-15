import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { approvalCard, fmtDate, short, statusEl, emptyState } from "../lib/ui.js";
import { chainOfRun } from "./chains.js";
import { follow } from "../lib/streams.js";
import { onLeave, state } from "../lib/state.js";

export async function runsScreen({ render }) {
  const r = await api("GET", `/runs?${qs({ workspace: state.workspace })}`);
  const rows = r.runs.map((run) =>
    h(
      "tr",
      {
        class: "link",
        tabindex: "0",
        onclick: () => (location.hash = `#/runs/${run.id}`),
        onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), (location.hash = `#/runs/${run.id}`)),
      },
      h("td", { class: "muted" }, fmtDate(run.startedAt)),
      h("td", {}, statusEl(run.status)),
      h("td", {}, run.agent ?? run.title ?? h("span", { class: "muted" }, "—")),
      h("td", { class: "mono" }, run.account ? `${run.account}/${run.model}` : h("span", { class: "muted" }, "—")),
      h("td", {}, short(run.input, 100)),
    ),
  );

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Actividad"),
        h("h2", {}, "Historial"),
        h("p", { class: "muted" }, "Los 50 últimos runs de este workspace, del CLI y de la API."),
      ),
      h("div", { class: "row page-actions" }, h("button", { type: "button", class: "ghost", onclick: () => location.reload() }, "Actualizar")),
    ),
    rows.length
      ? h("div", { class: "panel table-wrap" },
          h("table", { class: "data-table" },
            h("thead", {}, h("tr", {}, ...["Inicio", "Estado", "Agente", "Modelo", "Entrada"].map((t) => h("th", { scope: "col" }, t)))),
            h("tbody", {}, rows),
          ),
        )
      : emptyState("No hay runs todavía", "Cuando envíes un mensaje en el chat o ejecutes un skill, aparecerá aquí."),
  );
}

export async function runScreen({ id, render }) {
  const r = await api("GET", `/runs/${id}`);
  const run = r.run;
  let meta = {};
  try {
    meta = JSON.parse(run.metaJson ?? "{}") ?? {};
  } catch {}
  const chain = await chainOfRun(id);
  const out = h("pre", { class: "output-pre" }, run.output ?? "");
  const fields = [
    ["Estado", statusEl(run.status)],
    ["Origen", run.source],
    ["Agente", run.agent ?? run.title ?? ""],
    ["Cuenta / modelo", run.account ? `${run.account}/${run.model}` : ""],
    ["Enrutado", run.routingReason ?? ""],
    ["localOnly", run.localOnly ? "sí" : "no"],
    ["Inicio", fmtDate(run.startedAt)],
    ["Fin", fmtDate(run.endedAt)],
    ["Padre", run.parentRunId ? h("a", { href: `#/runs/${run.parentRunId}` }, run.parentRunId) : ""],
    ["Alcance", run.targetScope ?? ""],
    ["Error", run.error ? h("span", { class: "error" }, run.error) : ""],
    ["Cadena", meta.chain ?? ""],
    ["Delegado por", meta.delegatedBy ?? ""],
    ["Revisión", meta.review ? `${meta.review.action}${meta.review.feedback ? `: ${meta.review.feedback}` : ""}` : ""],
    ["Comprobación", meta.outputChecks?.length ? h("ul", { class: "warn small" }, meta.outputChecks.map((c) => h("li", {}, c))) : ""],
  ].filter(([, v]) => v !== "");
  const pending = r.approvals.filter((a) => a.status === "pending");
  const usage = r.usageEvents.reduce(
    (a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, cost: a.cost + (u.costUsd ?? 0) }),
    { input: 0, output: 0, cost: 0 },
  );
  const actions = h("div", { class: "row page-actions" });
  if (r.live?.kind === "chat") actions.append(h("a", { class: "btn-link primary", href: `#/chat/${id}` }, "Abrir en el chat"));
  if (r.live?.busy) {
    actions.append(
      h("button", { type: "button", class: "danger", onclick: () => api("POST", `/runs/${id}/cancel`).then(() => setTimeout(() => location.reload(), 300)) }, "Cancelar"),
    );
  }
  actions.append(h("a", { class: "btn-link", href: "#/runs" }, "← Volver al historial"));

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Run"),
        h("h2", {}, run.title ?? `Run ${run.id}`),
        h("p", { class: "muted mono" }, run.id),
      ),
      actions,
    ),
    h("div", { class: "panel" },
      h("table", { class: "detail-table" }, h("tbody", {}, fields.map(([k, v]) => h("tr", {}, h("th", { scope: "row" }, k), h("td", {}, v))))),
    ),
    pending.length
      ? h("section", { class: "section" },
          h("h3", { class: "section-title" }, "Esperando aprobación"),
          pending.map((a) => {
            let args = a.argsJson;
            try { args = JSON.parse(a.argsJson ?? "{}"); } catch {}
            return approvalCard({ ...a, args });
          }),
        )
      : "",
    chain,
    h("section", { class: "section" }, h("h3", { class: "section-title" }, "Entrada"), h("pre", { class: "panel output-pre" }, run.input ?? "")),
    h("section", { class: "section" }, h("h3", { class: "section-title" }, run.title?.startsWith("skill:") || run.title === "index" ? "Salida" : "Última respuesta"), h("div", { class: "panel" }, out)),
    r.messages.length
      ? h("section", { class: "section" },
          h("h3", { class: "section-title" }, `Mensajes (${r.messages.length})`),
          ...r.messages.map((m) =>
            h("details", { class: "panel detail-block" },
              h("summary", {}, h("span", { class: "mono" }, `${m.seq}. ${m.role}`), " ", h("span", { class: "muted" }, short(m.content, 80))),
              h("pre", { class: "output-pre" }, m.content ?? ""),
            ),
          ),
        )
      : "",
    r.toolCalls.length
      ? h("section", { class: "section" },
          h("h3", { class: "section-title" }, `Herramientas (${r.toolCalls.length})`),
          h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table" },
              h("thead", {}, h("tr", {}, ...["Herramienta", "Estado", "ms", "Argumentos"].map((t) => h("th", { scope: "col" }, t)))),
              h("tbody", {}, r.toolCalls.map((t) =>
                h("tr", {},
                  h("td", { class: "mono" }, t.toolName),
                  h("td", {}, t.status),
                  h("td", {}, t.durationMs ?? ""),
                  h("td", {}, h("details", {}, h("summary", {}, short(t.argsJson, 60)), h("pre", { class: "output-pre" }, t.argsJson ?? ""))),
                ),
              )),
            ),
          ),
        )
      : "",
    r.approvals.length
      ? h("section", { class: "section" },
          h("h3", { class: "section-title" }, `Aprobaciones (${r.approvals.length})`),
          h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table" },
              h("thead", {}, h("tr", {}, ...["Herramienta", "Estado", "Pedida", "Argumentos"].map((t) => h("th", { scope: "col" }, t)))),
              h("tbody", {}, r.approvals.map((a) =>
                h("tr", {},
                  h("td", { class: "mono" }, a.toolName),
                  h("td", {}, a.status),
                  h("td", { class: "muted" }, fmtDate(a.requestedAt)),
                  h("td", {}, h("pre", { class: "output-pre" }, short(a.argsJson, 300))),
                ),
              )),
            ),
          ),
        )
      : "",
    r.usageEvents.length
      ? h("section", { class: "section" }, h("h3", { class: "section-title" }, "Uso"), h("div", { class: "panel mono" }, `${usage.input} tokens de entrada · ${usage.output} de salida · $${usage.cost.toFixed(4)}`))
      : "",
  );

  // A skill or an index still running: its output arrives live.
  if (r.live && r.live.kind !== "chat") {
    follow(`/runs/${id}/events`, (e) => {
      if (e.type === "status" && e.log != null) out.textContent = e.log;
      if (e.type === "output") out.textContent += e.text;
      if (e.type === "status" && !e.busy) setTimeout(() => location.reload(), 300);
    }, { onLeave });
  }
}
