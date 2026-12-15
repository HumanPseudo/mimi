import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { approvalCard, confirmButton, fmtDate, short, statusEl } from "../lib/ui.js";
import { fileEditor } from "../lib/editor.js";
import { onLeave, state } from "../lib/state.js";

const CHAIN_TEMPLATE = `---
description: Qué hace esta cadena
steps:
  - {agent: "planner", pause: true}
  - {agent: "dev"}
---
Instrucciones comunes a todos los pasos (opcional).
`;

const PAUSE_MODES = [
  ["ask", "Pausar donde diga la cadena"],
  ["all", "Pausar después de cada paso"],
  ["skip", "Sin pausas"],
];

/** Polls while the screen is open; stops when leaving it. */
function every(ms, fn) {
  const timer = setInterval(fn, ms);
  onLeave(() => clearInterval(timer));
  fn();
}

/** One paused step: its answer, who gets it next, and the four decisions. */
export function pauseCard(p, onDecided) {
  const msg = h("span", { "aria-live": "polite" });
  const answer = h("textarea", { class: "code", rows: Math.min(24, Math.max(8, p.output.split("\n").length + 1)), spellcheck: "false", "aria-label": `Respuesta de ${p.agent}` });
  answer.value = p.output;
  answer.readOnly = true;
  const feedback = h("textarea", { rows: 3, placeholder: "Qué debe cambiar (el agente rehace el paso con esto)", "aria-label": "Cambios que pides" });
  const feedbackBox = h("div", { class: "stack", hidden: true }, feedback);

  const decide = async (body) => {
    try {
      await api("POST", `/chains/pauses/${p.runId}`, body);
      card.replaceChildren(h("p", { class: "ok" }, { continue: "Sigue con la respuesta tal cual.", edit: "Sigue con tu versión.", redo: `${p.agent} rehace el paso con tus cambios.`, cancel: "Cadena cancelada." }[body.action]));
      onDecided?.();
    } catch (e) {
      msg.className = "error";
      msg.textContent = e.data?.error === "pause_not_found" ? "Ya no está en pausa (decidida, caducada o la API se reinició)." : e.message;
    }
  };

  const editBtn = h("button", {
    type: "button",
    class: "ghost",
    onclick: () => {
      if (answer.readOnly) {
        answer.readOnly = false;
        answer.focus();
        editBtn.textContent = "Seguir con mi versión";
        editBtn.className = "primary";
      } else if (answer.value.trim()) decide({ action: "edit", output: answer.value });
    },
  }, "Editar");
  const redoBtn = h("button", {
    type: "button",
    class: "ghost",
    onclick: () => {
      if (feedbackBox.hidden) {
        feedbackBox.hidden = false;
        feedback.focus();
        redoBtn.textContent = "Enviar cambios";
      } else if (feedback.value.trim()) decide({ action: "redo", feedback: feedback.value });
    },
  }, "Pedir cambios");

  const card = h("div", { class: "msg approval pause-card", role: "group", "aria-label": `Pausa de ${p.agent}` },
    h("div", { class: "approval-head" },
      h("strong", {}, `${p.chain} · paso ${p.step}/${p.total} · ${p.agent}`),
      h("span", { class: "badge warn" }, "esperando tu revisión"),
    ),
    h("p", { class: "muted small" },
      p.nextAgent ? `Su respuesta pasa a ${p.nextAgent}. ` : "",
      `${p.route} · en pausa desde ${fmtDate(p.since)} · `,
      h("a", { href: `#/runs/${p.runId}` }, "ver el run"),
    ),
    p.checks?.length ? h("ul", { class: "warn small" }, p.checks.map((c) => h("li", {}, c))) : "",
    answer,
    feedbackBox,
    h("div", { class: "row" },
      h("button", { type: "button", class: "primary", onclick: () => decide({ action: "continue" }) }, "Continuar"),
      editBtn,
      redoBtn,
      confirmButton("Cancelar cadena", () => decide({ action: "cancel" })),
      msg,
    ),
  );
  return card;
}

/** The pauses of this workspace, refreshed; a card stays while you write in it. */
function pausesPanel() {
  const list = h("div", { class: "stack" });
  const shown = new Map();
  const section = h("section", { class: "section", hidden: true },
    h("h3", { class: "section-title" }, "Pausas pendientes"),
    h("p", { class: "muted small" }, "Revisa la respuesta antes de que pase al siguiente agente: continúa, edítala, pide cambios o cancela. Esperan una hora."),
    list,
  );
  const refresh = async () => {
    const r = await api("GET", `/chains/pauses?${qs({ workspace: state.workspace })}`).catch(() => null);
    if (!r) return;
    const ids = new Set(r.pauses.map((p) => p.runId));
    for (const [id, el] of shown) if (!ids.has(id) && !el.querySelector(".ok")) (el.remove(), shown.delete(id));
    for (const p of r.pauses) {
      if (shown.has(p.runId)) continue;
      const el = pauseCard(p, () => setTimeout(() => (el.remove(), shown.delete(p.runId), refresh()), 2500));
      shown.set(p.runId, el);
      list.append(el);
    }
    section.hidden = shown.size === 0;
  };
  return { el: section, refresh };
}

/** The steps of a chain run as they happen: GET /runs/:root/chain. */
function progressPanel(rootRunId, onEnd) {
  const body = h("div", { class: "stack" }, h("p", { class: "muted" }, "Empezando…"));
  // Tool calls of the steps that wait for approval (a step is not a live chat: they are shown here).
  const approvals = h("div", { class: "stack" });
  const asked = new Set();
  const panel = h("section", { class: "section" },
    h("h3", { class: "section-title" }, "Ejecución"),
    h("div", { class: "panel" }, body),
    approvals,
  );
  let ended = false;
  const refresh = async () => {
    if (ended) return;
    const r = await api("GET", `/runs/${rootRunId}/chain`).catch(() => null);
    if (!r) return;
    const end = safeJson(r.runs[0]?.metaJson).chainEnd;
    if (end) {
      ended = true;
      onEnd?.(end);
    }
    for (const run of r.runs.filter((x) => x.status === "running")) {
      const pending = await api("GET", `/approvals?${qs({ status: "pending", runId: run.id })}`).catch(() => ({ approvals: [] }));
      for (const a of pending.approvals) {
        if (asked.has(a.id)) continue;
        asked.add(a.id);
        approvals.append(approvalCard({ ...a, args: safeJson(a.argsJson), reason: `${run.agent}: ${a.reason ?? ""}` }));
      }
    }
    body.replaceChildren(
      h("ol", { class: "chain-steps" },
        r.runs.map((run) => {
          const meta = safeJson(run.metaJson);
          return h("li", {},
            statusEl(run.status), " ",
            h("a", { href: `#/runs/${run.id}` }, run.title ?? run.agent ?? run.id),
            h("span", { class: "muted small" }, ` · ${run.account ?? "—"}/${run.model ?? "—"}`),
            meta.review ? h("span", { class: "badge soft" }, `revisión: ${meta.review.action}`) : "",
            meta.outputChecks?.length ? h("span", { class: "badge warn", title: meta.outputChecks.join("\n") }, `${meta.outputChecks.length} aviso(s)`) : "",
            run.error ? h("div", { class: "error small" }, run.error) : "",
          );
        }),
      ),
    );
  };
  return { el: panel, refresh };
}

const safeJson = (s) => {
  try {
    return JSON.parse(s ?? "{}") ?? {};
  } catch {
    return {};
  }
};

export async function chainsScreen({ render, scope, name }) {
  const r = await api("GET", `/chains?${qs({ workspace: state.workspace })}`);
  const newName = h("input", { placeholder: "nombre", size: 14, "aria-label": "Nombre de la nueva cadena" });
  const newScope = h("select", { "aria-label": "Ámbito de la nueva cadena" },
    h("option", { value: "global" }, "global (~/.mimi)"),
    h("option", { value: "workspace" }, "este workspace"),
  );
  const pauses = pausesPanel();
  every(3000, pauses.refresh);

  const side = h("aside", { class: "side-panel panel" },
    h("div", { class: "side-panel-head" },
      h("h3", { class: "side-title" }, "Cadenas"),
      h("p", { class: "muted small" }, "Agentes en orden: cada uno recibe la respuesta del anterior."),
    ),
    // Files that do not parse are listed too, so they can be opened and fixed in the editor.
    r.chains.length || r.invalid?.length
      ? h("ul", { class: "list nav-list" },
          [...r.chains, ...(r.invalid ?? [])].map((c) =>
            h("li", {},
              h("a", { href: `#/chains/${c.scope}/${c.name}`, class: `nav-list-link ${c.name === name && c.scope === scope ? "active" : ""}`, title: c.error ?? c.shape },
                h("span", { class: "nav-list-name" }, c.name),
                c.error ? h("span", { class: "badge bad" }, "no válida") : "",
                c.missing?.length ? h("span", { class: "badge bad", title: `Faltan: ${c.missing.join(", ")}` }, "!") : "",
                h("span", { class: `badge ${c.scope === "global" ? "" : "soft"}` }, c.scope === "global" ? "global" : "ws"),
              ),
            ),
          ),
        )
      : h("p", { class: "muted small" }, "Sin cadenas. Crea las de partida con ", h("code", {}, "mimi agents seed"), " o una nueva aquí."),
    h("div", { class: "side-panel-section" },
      h("h4", { class: "subsection-title" }, "Nueva cadena"),
      h("div", { class: "stack" },
        newName,
        newScope,
        h("button", { type: "button", class: "ghost", onclick: () => newName.value && (location.hash = `#/chains/${newScope.value}/${newName.value.trim().toLowerCase()}`) }, "Crear"),
      ),
      h("p", { class: "muted small" }, "Una del workspace sustituye entera a la global del mismo nombre."),
    ),
  );

  const head = (title, sub) =>
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Configuración"),
        h("h2", {}, title),
        h("p", { class: "muted" }, sub),
      ),
    );

  if (!name) {
    render(
      head("Cadenas de agentes", "Planifica con un modelo, prepara con otro y ejecuta con un tercero, revisando entre pasos."),
      pauses.el,
      h("div", { class: "cols" }, side, h("div", { class: "panel empty-select" }, h("p", { class: "muted" }, "Elige una cadena de la lista o crea una nueva."))),
    );
    return;
  }

  const chain = r.chains.find((c) => c.name === name && c.scope === scope);
  const broken = (r.invalid ?? []).find((c) => c.name === name && c.scope === scope);
  const ref = { kind: "chain", scope, name, workspace: state.workspace };
  const editor = fileEditor(ref, { template: CHAIN_TEMPLATE, onSaved: () => setTimeout(() => location.reload(), 300), onLeave });
  const del = confirmButton("Borrar cadena", async () => {
    await api("DELETE", "/files", { ...ref, hash: editor.hash });
    location.hash = "#/chains";
  });

  // Run it: a request, how to pause, and the steps as they go.
  const input = h("textarea", { rows: 4, placeholder: "La petición: la recibe el primer paso", "aria-label": "Petición para la cadena" });
  const mode = h("select", { "aria-label": "Pausas" }, PAUSE_MODES.map(([v, label]) => h("option", { value: v }, label)));
  const runMsg = h("span", { "aria-live": "polite" });
  const progress = h("div");
  const runIt = async (confirmLocalOnlyOff = false) => {
    if (!input.value.trim()) return;
    runMsg.className = "muted";
    runMsg.textContent = "Lanzando…";
    try {
      const res = await api("POST", `/chains/${name}/runs`, { workspace: state.workspace, input: input.value, pauses: mode.value, confirmLocalOnlyOff });
      runMsg.className = "ok";
      runMsg.textContent = "En marcha. Si pausa, la revisión aparece arriba.";
      const p = progressPanel(res.rootRunId, (end) => {
        runMsg.className = end.status === "done" ? "ok" : "error";
        runMsg.textContent = end.status === "done"
          ? `Terminada: ${end.steps} paso(s).`
          : `${end.status === "cancelled" ? "Cancelada" : "Falló"}${end.error ? `: ${end.error}` : ""}.`;
      });
      progress.replaceChildren(p.el);
      every(2500, p.refresh);
    } catch (e) {
      runMsg.className = "error";
      if (e.data?.error === "local_only_downgrade") {
        runMsg.replaceChildren("El último run del workspace era localOnly. ", h("button", { type: "button", class: "ghost", onclick: () => runIt(true) }, "Lanzar igualmente"));
      } else runMsg.textContent = e.data?.error === "agent_not_found" ? `Faltan agentes: ${(e.data.detail ?? []).join(", ")}` : e.message;
    }
  };

  const steps = chain
    ? h("ol", { class: "chain-steps" },
        chain.steps.map((s) =>
          h("li", {},
            h("a", { href: `#/agents/global/${s.agent}` }, h("strong", {}, s.agent)),
            s.next ? h("span", { class: "muted" }, ` → elige entre ${s.next.join(", ")}`) : "",
            s.model ? h("span", { class: "badge soft mono" }, s.model) : "",
            s.localOnly ? h("span", { class: "badge" }, "localOnly") : "",
            s.pause ? h("span", { class: "badge warn" }, "pausa para revisar") : "",
            chain.missing.includes(s.agent) ? h("span", { class: "badge bad" }, "no existe") : "",
          ),
        ),
      )
    : broken
      ? h("p", { class: "error" }, `El archivo no es válido: ${broken.error}. Corrígelo abajo y guarda.`)
      : h("p", { class: "muted" }, "Nueva: escribe los pasos en el archivo y guarda.");

  render(
    head(`Cadena ${name}`, chain?.description ?? (scope === "global" ? "~/.mimi/chains" : ".mimi/chains")),
    pauses.el,
    h("div", { class: "cols" },
      side,
      h("div", { class: "stack-lg" },
        h("section", { class: "section" },
          h("h3", { class: "section-title" }, "Pasos"),
          h("div", { class: "panel" },
            steps,
            chain?.missing.length ? h("p", { class: "error small" }, `Faltan agentes: ${chain.missing.join(", ")}. Créalos en Agentes.`) : "",
          ),
        ),
        chain
          ? h("section", { class: "section" },
              h("h3", { class: "section-title" }, "Ejecutar"),
              h("div", { class: "panel stack" },
                input,
                h("div", { class: "row" }, mode, h("button", { type: "button", class: "primary", onclick: () => runIt() }, "Ejecutar"), runMsg),
                h("p", { class: "muted small" }, "Las herramientas que piden aprobación (por ejemplo el bash del executor) aparecen abajo, en Ejecución, para aprobarlas o denegarlas."),
              ),
              progress,
            )
          : "",
        h("section", { class: "section" },
          h("h3", { class: "section-title" }, "Archivo de la cadena"),
          h("details", { class: "panel detail-block" },
            h("summary", {}, "Qué se puede poner en cada paso"),
            h("ul", { class: "small" },
              h("li", {}, h("code", {}, "agent"), ": el agente (obligatorio)."),
              h("li", {}, h("code", {}, "model"), ", ", h("code", {}, "fallback"), ": otro modelo solo en esta cadena, p. ej. ", h("code", {}, "claude/claude-opus-4-7"), "."),
              h("li", {}, h("code", {}, "pause: true"), ": para tras el paso para que revises su respuesta."),
              h("li", {}, h("code", {}, "next: [dev, devops]"), ": el paso elige quién sigue."),
              h("li", {}, h("code", {}, "localOnly: true"), ": modelo local; los pasos siguientes también."),
              h("li", {}, h("code", {}, "delegates"), ", ", h("code", {}, "task"), ": delegados y tarea propia (", h("code", {}, "{{input}}"), ", ", h("code", {}, "{{previous}}"), ")."),
            ),
          ),
          editor.el,
          h("div", { class: "row" }, del),
        ),
      ),
    ),
  );
}

/** For the run screen: the chain a run belongs to, when it has more than one run. */
export async function chainOfRun(id) {
  const r = await api("GET", `/runs/${id}/chain`).catch(() => null);
  if (!r || r.count < 2) return "";
  return h("section", { class: "section" },
    h("h3", { class: "section-title" }, `Cadena de runs (${r.count})`),
    h("div", { class: "panel" },
      h("ol", { class: "chain-steps" },
        r.runs.map((run) => {
          const meta = safeJson(run.metaJson);
          return h("li", { class: run.id === id ? "current" : "" },
            statusEl(run.status), " ",
            run.id === id ? h("strong", {}, run.title ?? run.agent ?? run.id) : h("a", { href: `#/runs/${run.id}` }, run.title ?? run.agent ?? run.id),
            h("span", { class: "muted small" }, ` · ${short(run.output ?? run.error ?? "", 80)}`),
            meta.review ? h("span", { class: "badge soft" }, `revisión: ${meta.review.action}`) : "",
          );
        }),
      ),
    ),
  );
}
