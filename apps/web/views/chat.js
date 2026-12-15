import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { follow } from "../lib/streams.js";
import { approvalCard, short, statusEl } from "../lib/ui.js";
import { vaultBox } from "../lib/components.js";
import { onLeave, state } from "../lib/state.js";

export async function chatScreen({ runId, render }) {
  const [agents, config] = await Promise.all([
    api("GET", `/agents?${qs({ workspace: state.workspace })}`).catch(() => ({ agents: [] })),
    api("GET", `/files?${qs({ kind: "workspace-config", workspace: state.workspace })}`).catch(() => ({ content: "" })),
  ]);
  // The agent a run gets without choosing one: the workspace's, else "default" (as the API does).
  const defaultAgent = (() => {
    try {
      return JSON.parse(config.content || "{}").agent ?? "default";
    } catch {
      return "default";
    }
  })();
  const agentSel = h(
    "select",
    { "aria-label": "Agente", class: "chat-agent-select" },
    h("option", { value: "" }, `${defaultAgent} (el del workspace)`),
    ...agents.agents.filter((a) => a.name !== defaultAgent).map((a) => h("option", { value: a.name }, a.name)),
  );
  // Before the first message: who answers, what it does and with which model.
  const intro = h("div", { class: "chat-intro" });
  const showIntro = () => {
    const a = agents.agents.find((x) => x.name === (agentSel.value || defaultAgent));
    intro.replaceChildren(
      h("p", { class: "chat-intro-name" }, a?.name ?? defaultAgent),
      h("p", {}, a?.description ?? "Sin descripción: añádela en Agentes."),
      a?.model
        ? h("p", { class: "muted" }, "Responde con ", h("span", { class: "mono" }, a.model), a.fallback?.length ? `; si falla, ${a.fallback.join(", ")}` : "", ".")
        : h("p", { class: "error" }, "Este agente no tiene modelo. ", h("a", { href: `#/agents/${a?.scope ?? "global"}/${a?.name ?? defaultAgent}` }, "Elegir uno")),
    );
  };
  agentSel.addEventListener("change", showIntro);
  const list = h("div", { class: "chat-log", "aria-live": "off", "aria-label": "Mensajes" });
  const input = h("textarea", { rows: 3, placeholder: "Escribe un mensaje", "aria-label": "Mensaje", class: "chat-input" });
  const send = h("button", { type: "button", class: "primary" }, "Enviar");
  const cancel = h("button", { type: "button", class: "danger", disabled: true }, "Detener");
  const info = h("div", { class: "muted chat-status", "aria-live": "polite" });
  let streaming = null;
  let busy = false;
  // A closed chat whose Pi session was saved reopens on the next message.
  let live = false;
  let resumable = false;
  const setBusy = (b) => {
    busy = b;
    send.disabled = b;
    cancel.disabled = !b;
  };
  const add = (role, text) => {
    const el = h("div", { class: `msg ${role}` }, text);
    list.append(el);
    el.scrollIntoView({ block: "end" });
    return el;
  };

  function onEvent(e) {
    if (e.type === "thinking") {
      streaming ??= add("assistant streaming", "");
      if (!streaming.textContent) streaming.textContent = "pensando…";
    } else if (e.type === "text") {
      streaming ??= add("assistant streaming", "");
      streaming.textContent = e.text;
      streaming.scrollIntoView({ block: "end" });
    } else if (e.type === "message") {
      if (e.role === "assistant") {
        if (streaming) streaming.remove();
        streaming = null;
        if (e.text) add("assistant", e.text);
      } else if (e.role === "user") add("user", e.text);
      else if (e.role === "toolResult") {
        list.append(h("details", { class: "msg tool" }, h("summary", {}, `resultado de ${e.toolName ?? "herramienta"}`), h("pre", {}, short(e.text, 4000))));
      }
    } else if (e.type === "checks") {
      // mimi's procedural check of the answer (0 tokens): mixed scripts, cited files that do not exist.
      list.append(h("div", { class: "msg checks warn", role: "note" }, h("strong", {}, "Revisa la respuesta: "), h("ul", {}, e.items.map((c) => h("li", {}, c)))));
    } else if (e.type === "approval") {
      list.append(approvalCard(e));
      list.lastChild.scrollIntoView({ block: "end" });
    } else if (e.type === "tool_start") {
      add("tool", `→ ${e.name} ${short(JSON.stringify(e.args ?? {}), 200)}`);
    } else if (e.type === "status") {
      setBusy(Boolean(e.busy));
      info.replaceChildren(statusEl(e.status), e.error ? h("span", { class: "error" }, ` ${e.error}`) : "");
      if (e.live) live = true;
      else if (e.live === false) {
        live = false;
        if (resumable) info.append(" · conversación guardada: escribe para seguirla.");
        else {
          info.append(" · sesión cerrada: el historial queda; para seguir, empieza un chat nuevo.");
          send.disabled = true;
        }
      }
    } else if (e.type === "closed") {
      live = false;
      resumable = true;
      info.append(" · en pausa: escribe para seguir la conversación.");
    }
  }

  /** Reopens the saved session and follows its events before the message goes out. */
  async function reopen(confirmLocalOnlyOff) {
    await api("POST", `/runs/${runId}/resume`, { confirmLocalOnlyOff });
    await new Promise((resolve) => {
      follow(`/runs/${runId}/events`, (e) => {
        onEvent(e);
        resolve();
      }, { onLeave }).finally(resolve);
    });
  }

  async function start(confirmLocalOnlyOff = false) {
    const text = input.value.trim();
    if (!text) return;
    try {
      if (!runId) {
        const r = await api("POST", "/runs", { workspace: state.workspace, agent: agentSel.value || undefined, input: text, confirmLocalOnlyOff });
        input.value = "";
        location.hash = `#/chat/${r.runId}`;
      } else {
        setBusy(true);
        if (!live) await reopen(confirmLocalOnlyOff);
        setBusy(true);
        await api("POST", `/runs/${runId}/messages`, { input: text });
        input.value = "";
      }
    } catch (e) {
      setBusy(false);
      if (e.data.error === "local_only_downgrade") {
        info.replaceChildren(
          h("span", { class: "warn" }, "El último run de este workspace era localOnly y este agente no lo es. "),
          h("button", { type: "button", class: "ghost", onclick: () => start(true) }, "Enviar igualmente a un modelo no local"),
        );
      } else if (Array.isArray(e.data.detail) && e.data.detail.some((d) => d.why === "almacén de secretos bloqueado")) {
        info.replaceChildren(vaultBox({ initialized: true, unlocked: false }, () => start()));
      } else if (e.data.error === "run_not_resumable" || e.data.error === "session_not_found") {
        resumable = false;
        send.disabled = true;
        info.replaceChildren(h("span", { class: "error" }, "Esta conversación no se guardó y no se puede seguir. "), h("a", { href: "#/chat" }, "Empezar un chat nuevo"));
      } else if (["no_model_available", "agent_not_found", "agent_without_model"].includes(e.data.error)) {
        info.replaceChildren(h("span", { class: "error" }, e.message, " "), h("a", { href: "#/start" }, "Elegir modelo o cuenta"));
      } else {
        info.replaceChildren(h("span", { class: "error" }, e.message));
      }
    }
  }

  send.onclick = () => start();
  cancel.onclick = () => api("POST", `/runs/${runId}/cancel`).catch((e) => (info.textContent = e.message));
  // Enter sends, as in any chat; Shift+Enter adds a line.
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (!busy) start();
  });

  const head = h(
    "div",
    { class: "page-head" },
    h("div", { class: "page-head-main" }, h("h2", {}, "Chat")),
    h("div", { class: "row page-actions" },
      runId ? h("span", { class: "muted mono run-id" }, runId) : agentSel,
      h("button", { type: "button", class: "ghost", onclick: () => (location.hash = "#/chat") }, "Nuevo chat"),
      runId ? h("a", { class: "btn-link", href: `#/runs/${runId}` }, "Ver detalle") : "",
    ),
  );

  const shell = h("div", { class: "chat-shell panel" },
    list,
    h("div", { class: "chat-compose" },
      input,
      h("div", { class: "row chat-compose-actions" }, send, cancel, h("span", { class: "muted compose-hint" }, "Enter envía; Shift+Enter añade una línea")),
      info,
    ),
  );
  input.id = "chat-input";

  render(head, shell);
  if (!runId) {
    showIntro();
    list.append(intro);
  }

  if (runId) {
    const r = await api("GET", `/runs/${runId}`);
    if (r.run.agent) {
      head.querySelector(".page-actions")?.prepend(
        h("span", { class: "badge" }, r.run.agent),
        h("span", { class: "badge" }, `${r.run.account}/${r.run.model}`),
      );
    }
    for (const m of r.messages) {
      if (m.role === "toolResult") {
        list.append(h("details", { class: "msg tool" }, h("summary", {}, "resultado de herramienta"), h("pre", {}, short(m.content, 4000))));
      } else if (m.content) {
        add(m.role === "user" ? "user" : "assistant", m.content);
      }
    }
    live = Boolean(r.live);
    resumable = Boolean(r.resumable);
    if (r.live) {
      for (const a of r.approvals.filter((x) => x.status === "pending").reverse()) {
        list.append(approvalCard({ ...a, args: a.argsJson }));
      }
    }
    follow(`/runs/${runId}/events`, onEvent, { onLeave });
  }
  input.focus();
}
