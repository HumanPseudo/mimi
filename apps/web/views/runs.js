import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { approvalCard, fmtDate, short, statusEl, emptyState, when } from "../lib/ui.js";
import { chainOfRun } from "./chains.js";
import { follow } from "../lib/streams.js";
import { onLeave, state } from "../lib/state.js";

/** What a run was asked, in one line: for a chain step, the user's request rather than mimi's step header. */
function asked(run) {
  const text = run.input ?? "";
  const original = /Petición original del usuario:\n([^\n]+)/.exec(text)?.[1];
  if (original) return original;
  const cut = text.lastIndexOf("\n\n---\n\n");
  return (cut >= 0 ? text.slice(cut + 7) : text).split("\n").find((l) => l.trim()) ?? "";
}

export async function runsScreen({ render }) {
  const r = await api("GET", `/runs?${qs({ workspace: state.workspace })}`);
  // Chain steps and delegated runs hang from the run that started them: one group each.
  const byId = new Map(r.runs.map((x) => [x.id, x]));
  const kids = new Map();
  for (const run of r.runs) {
    if (run.parentRunId && byId.has(run.parentRunId)) kids.set(run.parentRunId, [...(kids.get(run.parentRunId) ?? []), run]);
  }
  const descendants = (run) => (kids.get(run.id) ?? []).sort((a, b) => a.startedAt.localeCompare(b.startedAt)).flatMap((k) => [k, ...descendants(k)]);
  const roots = r.runs.filter((x) => !x.parentRunId || !byId.has(x.parentRunId));

  const status = h("select", { "aria-label": "Estado" },
    h("option", { value: "" }, "Todos los estados"),
    h("option", { value: "failed" }, "Con error"),
    h("option", { value: "running" }, "En curso"),
    h("option", { value: "done" }, "Terminados"),
  );
  const agentNames = [...new Set(r.runs.map((x) => x.agent).filter(Boolean))].sort();
  const agent = h("select", { "aria-label": "Agente" }, h("option", { value: "" }, "Todos los agentes"), agentNames.map((n) => h("option", { value: n }, n)));
  const search = h("input", { type: "search", placeholder: "Buscar en lo pedido", "aria-label": "Buscar en lo pedido" });
  const body = h("tbody", {});

  const row = (run, child) => {
    const meta = (() => {
      try {
        return JSON.parse(run.metaJson ?? "{}");
      } catch {
        return {};
      }
    })();
    const what = child
      ? run.title ?? asked(run)
      : meta.chain
        ? `Cadena ${meta.chain}: ${asked(run)}`
        : run.title === "index"
          ? `Indexar documentos${run.input?.includes("--full") ? " (todo)" : ""}`
          : run.title ?? asked(run);
    const open = () => (location.hash = `#/runs/${run.id}`);
    return h("tr", { class: `link ${child ? "child" : ""}`, tabindex: "0", onclick: open, onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open()) },
      h("td", {}, statusEl(run.status)),
      h("td", { class: "run-what" }, h("span", { class: "run-what-text", title: what }, what || h("span", { class: "muted" }, "(sin entrada)")), run.error ? h("span", { class: "error small run-error" }, short(run.error, 140)) : ""),
      h("td", {}, run.agent ?? h("span", { class: "muted" }, "—")),
      h("td", { class: "mono small" }, run.account ? `${run.account}/${run.model}` : h("span", { class: "muted" }, "—")),
      h("td", { class: "muted nowrap", title: fmtDate(run.startedAt) }, when(run.startedAt)),
    );
  };

  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const fits = (run) =>
      (!status.value || run.status === status.value) &&
      (!agent.value || run.agent === agent.value) &&
      (!q || `${run.input ?? ""} ${run.title ?? ""}`.toLowerCase().includes(q));
    // A group shows when its root or any of its steps fits; then it shows whole.
    const groups = roots.map((root) => [root, ...descendants(root)]).filter((g) => g.some(fits));
    body.replaceChildren(...groups.flatMap(([root, ...rest]) => [row(root, false), ...rest.map((k) => row(k, true))]));
    empty.hidden = groups.length > 0;
  };
  const empty = h("p", { class: "muted table-empty" }, "Ningún run coincide con los filtros.");
  for (const el of [status, agent]) el.addEventListener("change", draw);
  search.addEventListener("input", draw);

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" }, h("h2", {}, "Historial")),
      h("div", { class: "row page-actions" }, h("button", { type: "button", class: "ghost", onclick: () => location.reload() }, "Actualizar")),
    ),
    r.runs.length
      ? [
          h("div", { class: "row filters" }, search, status, agent, h("span", { class: "muted small" }, `Los ${r.runs.length} últimos runs`)),
          h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table runs-table" },
              h("thead", {}, h("tr", {}, ...["Estado", "Qué se pidió", "Agente", "Modelo", "Cuándo"].map((t) => h("th", { scope: "col" }, t)))),
              body,
            ),
            empty,
          ),
        ]
      : emptyState("No hay runs todavía", "Cuando envíes un mensaje en el chat o ejecutes una cadena, aparecerá aquí.", h("a", { class: "btn-link primary", href: "#/chat" }, "Ir al chat")),
  );
  draw();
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
