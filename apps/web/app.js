// mimi dashboard: plain modules, no build. Every screen edits the same files
// as the CLI through the API (D9). Data only ever goes into textContent.

// --- Token: from #token=… once, then kept in this browser ---
{
  const m = location.hash.match(/^#token=([^&]+)(?:&ws=(.+))?$/);
  if (m) {
    localStorage.setItem("mimi.token", decodeURIComponent(m[1]));
    if (m[2]) localStorage.setItem("mimi.workspace", decodeURIComponent(m[2]));
    history.replaceState(null, "", "#/");
  }
}

const main = document.getElementById("main");
const wsSelect = document.getElementById("workspace");
let cleanups = [];
const onLeave = (fn) => cleanups.push(fn);
/** Replaces the screen; nested arrays and empty values are allowed, as in h(). */
const render = (...kids) => main.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false && k !== ""));

// --- Helpers ---

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (["value", "checked", "disabled", "href", "type", "placeholder", "rows", "selected", "title", "open"].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}

class ApiError extends Error {
  constructor(status, data) {
    // Routing errors carry the skipped models: "ref: why" per line.
    const detail = Array.isArray(data?.detail) ? data.detail.map((d) => (d.ref ? `${d.ref}: ${d.why}` : JSON.stringify(d))).join("\n") : data?.detail;
    super(detail ? `${data.error}: ${detail}` : data?.error ?? `HTTP ${status}`);
    this.status = status;
    this.data = data ?? {};
  }
}

const authHeader = () => ({ Authorization: `Bearer ${localStorage.getItem("mimi.token") ?? ""}` });

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { ...authHeader(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    showLogin();
    throw new ApiError(401, data);
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== "")).toString();
const fmtDate = (d) => (d ? new Date(d).toLocaleString() : "");
const short = (s, n = 120) => (s && s.length > n ? s.slice(0, n) + "…" : s ?? "");
const statusEl = (s) => h("span", { class: `status-${s}` }, s);
const workspace = () => wsSelect.value || null;
const money = (n) => `$${(n ?? 0).toFixed(n >= 100 ? 0 : 2)}`;
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} k` : String(n ?? 0));

/** "spent / limit" with a bar; no limit: just the spend. */
function meter(spent, limit, fmt) {
  if (limit == null) return h("span", {}, fmt(spent));
  const pct = limit > 0 ? Math.min(100, (100 * spent) / limit) : 100;
  const bar = h("div", { class: pct >= 100 ? "over" : pct >= 80 ? "near" : "" });
  bar.style.width = `${pct}%`;
  return h("div", { class: "meter", title: `${fmt(spent)} de ${fmt(limit)}` }, bar, h("span", {}, `${fmt(spent)} / ${fmt(limit)}`));
}

/** A tool call waiting for a decision. */
function approvalCard(a) {
  const msg = h("span", { class: "muted" });
  const decide = (approve) =>
    api("POST", `/approvals/${a.id}`, { approve }).then(
      () => card.replaceChildren(h("span", { class: approve ? "ok" : "warn" }, `${approve ? "Aprobada" : "Denegada"}: ${a.toolName}`)),
      (e) => (msg.textContent = e.data.error === "approval_not_pending" ? "Ya no está pendiente (decidida, caducada o el run terminó)." : e.message),
    );
  const card = h(
    "div",
    { class: "msg approval" },
    h("strong", {}, `¿Permitir ${a.toolName}?`),
    h("div", { class: "muted" }, a.reason ?? ""),
    h("pre", {}, short(typeof a.args === "string" ? a.args : JSON.stringify(a.args ?? {}, null, 2), 1500)),
    h("div", { class: "row" }, h("button", { class: "primary", onclick: () => decide(true) }, "Aprobar"), h("button", { class: "danger", onclick: () => decide(false) }, "Denegar"), msg),
  );
  return card;
}

/** Reads a server-sent event stream with the token in a header (EventSource cannot send one). */
async function follow(path, onEvent) {
  const controller = new AbortController();
  onLeave(() => controller.abort());
  try {
    const res = await fetch(path, { headers: authHeader(), signal: controller.signal });
    if (!res.ok) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) onEvent(JSON.parse(data));
      }
    }
  } catch (e) {
    if (e.name !== "AbortError") console.error(e);
  }
}

/** A button that asks once more in place, instead of a browser dialog. */
function confirmButton(label, action, cls = "danger") {
  let armed = false;
  const b = h("button", {
    class: cls,
    onclick: async () => {
      if (!armed) {
        armed = true;
        b.textContent = `¿Seguro? ${label}`;
        setTimeout(() => {
          armed = false;
          b.textContent = label;
        }, 4000);
        return;
      }
      await action();
    },
  }, label);
  return b;
}

// --- File editor: hash locking, validation errors, versions, external changes ---

function fileEditor(ref, { template = "", onSaved, rows } = {}) {
  let hash = null;
  let saved = "";
  const area = h("textarea", { class: "code", spellcheck: "false", rows });
  const msg = h("div", { class: "muted" });
  const versions = h("select", { onchange: () => loadVersion() }, h("option", { value: "" }, "Versiones anteriores…"));
  const dirty = () => area.value !== saved;
  const say = (text, cls = "muted") => {
    msg.className = cls;
    msg.textContent = text;
  };

  async function load(note) {
    const r = await api("GET", `/files?${qs(ref)}`);
    hash = r.hash;
    saved = r.exists ? r.content : "";
    area.value = r.exists ? r.content : template;
    say(note ?? (r.exists ? "" : "El archivo no existe: se creará al guardar."));
    const v = await api("GET", `/files/versions?${qs(ref)}`);
    versions.replaceChildren(
      h("option", { value: "" }, v.versions.length ? "Versiones anteriores…" : "Sin versiones anteriores"),
      ...v.versions.map((x) => h("option", { value: x.id }, `${x.id.replace(/T(\d\d)-(\d\d)-(\d\d).*/, " $1:$2:$3")} (${x.bytes} B)`)),
    );
  }

  async function loadVersion() {
    if (!versions.value) return;
    const r = await api("GET", `/files/version?${qs({ ...ref, id: versions.value })}`);
    area.value = r.content;
    say("Versión cargada en el editor. Guarda para restaurarla.", "warn");
  }

  async function save() {
    try {
      const r = await api("PUT", "/files", { ...ref, content: area.value, hash });
      hash = r.hash;
      saved = area.value;
      say(`Guardado ${new Date().toLocaleTimeString()}. Vale desde la siguiente sesión.`, "ok");
      await load(msg.textContent);
      onSaved?.();
    } catch (e) {
      if (e.status === 409) say("El archivo cambió en disco desde que lo abriste. Copia tus cambios y pulsa Recargar.", "error");
      else say(e.message, "error");
    }
  }

  // Edited elsewhere (TUI, editor): reload if there is nothing unsaved here, else warn.
  async function check() {
    const r = await api("GET", `/files?${qs(ref)}`).catch(() => null);
    if (!r || r.hash === hash) return;
    if (!dirty()) await load("Recargado: el archivo cambió en disco.");
    else say("El archivo cambió en disco y tienes cambios sin guardar.", "warn");
  }
  const timer = setInterval(check, 5000);
  window.addEventListener("focus", check);
  onLeave(() => {
    clearInterval(timer);
    window.removeEventListener("focus", check);
  });
  area.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") {
      e.preventDefault();
      save();
    }
  });

  const el = h("div", {}, area, h("div", { class: "row" }, h("button", { class: "primary", onclick: save }, "Guardar"), h("button", { onclick: () => load() }, "Recargar"), versions, msg));
  load().catch((e) => say(e.message, "error"));
  return { el, area, save, load, get hash() { return hash; } };
}

// --- Vault and model chain: used by Empezar, Secretos and Agentes ---

/** Create or unlock the passphrase-protected identity, or say it is ready. */
function vaultBox(state, onDone) {
  const msg = h("span");
  const fail = (e) => ((msg.className = "error"), (msg.textContent = e.message));
  if (state.unlocked) return h("p", { class: "ok" }, "Frase de paso lista: los secretos se pueden usar.");
  const p1 = h("input", { type: "password", placeholder: "frase de paso", autocomplete: "new-password", size: 28 });
  if (!state.initialized) {
    const p2 = h("input", { type: "password", placeholder: "repítela", autocomplete: "new-password", size: 28 });
    const create = async () => {
      if (p1.value !== p2.value) return fail(new Error("no coinciden"));
      if (p1.value.length < 8) return fail(new Error("mínimo 8 caracteres"));
      await api("POST", "/vault/init", { passphrase: p1.value }).then(onDone, fail);
    };
    return h(
      "div",
      {},
      h("p", { class: "muted" }, "Protege las keys de tus cuentas (cifradas con age post-cuántico en ~/.mimi). Guárdala bien: sin ella se pierden los secretos."),
      h("div", { class: "row" }, p1, p2, h("button", { class: "primary", onclick: create }, "Crear"), msg),
    );
  }
  const unlock = () => api("POST", "/vault/unlock", { passphrase: p1.value }).then(onDone, (e) => fail(e.status === 422 ? new Error("frase de paso incorrecta") : e));
  p1.addEventListener("keydown", (e) => e.key === "Enter" && unlock());
  return h(
    "div",
    {},
    h("p", { class: "muted" }, "Desbloquea los secretos para este dashboard (se queda abierto hasta cerrarlo)."),
    h("div", { class: "row" }, p1, h("button", { class: "primary", onclick: unlock }, "Desbloquear"), msg),
  );
}

/** Model and fallback of an agent, from the models of your accounts. */
async function modelPicker({ name, scope, current, onSaved }) {
  const r = await api("GET", "/models");
  if (!r.models.length) return h("p", { class: "muted" }, "Aún no hay modelos: añade una cuenta en ", h("a", { href: "#/start" }, "Empezar"), " o en Cuentas.");
  const byAccount = Object.groupBy(r.models, (m) => m.account);
  const options = (selected) =>
    Object.entries(byAccount).map(([account, models]) =>
      h("optgroup", { label: account + (models[0].paused ? " (en pausa)" : "") }, models.map((m) => h("option", { value: m.ref, selected: selected(m.ref) }, m.name === m.id ? m.id : `${m.name} · ${m.id}`))),
    );
  const model = h("select", {}, h("option", { value: "" }, "elige un modelo…"), options((ref) => ref === current?.model));
  const fallback = h("select", { multiple: true, size: 4, title: "Ctrl+clic para elegir varios, en orden de preferencia" }, options((ref) => (current?.fallback ?? []).includes(ref)));
  const msg = h("span");
  const save = async () => {
    if (!model.value) return ((msg.className = "error"), (msg.textContent = "elige un modelo"));
    try {
      const fb = [...fallback.selectedOptions].map((o) => o.value).filter((v) => v !== model.value);
      await api("PUT", `/agents/${name}/model`, { scope, workspace: workspace(), model: model.value, fallback: fb });
      msg.className = "ok";
      msg.textContent = "Guardado. Vale desde la siguiente sesión.";
      onSaved?.();
    } catch (e) {
      msg.className = "error";
      msg.textContent = e.message;
    }
  };
  return h(
    "div",
    { class: "panel" },
    h("div", { class: "row" }, h("strong", {}, "Modelo"), model),
    h("div", { class: "row" }, h("strong", {}, "Si falla"), fallback, h("span", { class: "muted" }, "opcional: los siguientes de la cadena (429, caída, límite)")),
    h("div", { class: "row" }, h("button", { class: "primary", onclick: save }, "Guardar"), msg),
  );
}

/** Add an account: a provider of Pi's catalog, or any OpenAI-compatible endpoint. */
async function accountForm(onDone) {
  const r = await api("GET", "/models");
  const vault = await api("GET", "/secrets");
  const name = h("input", { placeholder: "nombre (p. ej. nvidia)", size: 18 });
  const provider = h(
    "select",
    { onchange: () => sync() },
    h("option", { value: "" }, "proveedor…"),
    r.providers.map((p) => h("option", { value: p.id }, `${p.id} (${p.models} modelos)`)),
    h("option", { value: "custom" }, "otro endpoint compatible con OpenAI (Ollama, llama.cpp…)"),
  );
  const custom = h("input", { placeholder: "nombre del proveedor (p. ej. ollama)", size: 22 });
  const baseUrl = h("input", { placeholder: "http://127.0.0.1:11434/v1", size: 30 });
  const models = h("input", { placeholder: "modelos, separados por comas", size: 30 });
  const key = h("input", { type: "password", placeholder: "API key (vacía si no hace falta)", autocomplete: "off", size: 34 });
  const customRow = h("div", { class: "row" }, custom, baseUrl, models);
  const msg = h("span");
  const sync = () => {
    customRow.hidden = provider.value !== "custom";
    if (provider.value && provider.value !== "custom" && !name.value) name.value = provider.value;
  };
  sync();
  const add = async () => {
    const isCustom = provider.value === "custom";
    try {
      if (key.value && !vault.initialized) throw new Error("primero crea la frase de paso (paso 1)");
      await api("POST", "/accounts", {
        name: name.value.trim(),
        provider: isCustom ? custom.value.trim() : provider.value,
        baseUrl: isCustom ? baseUrl.value.trim() : undefined,
        models: isCustom ? models.value.split(",").map((m) => m.trim()).filter(Boolean) : undefined,
        key: key.value,
      });
      key.value = "";
      onDone?.();
    } catch (e) {
      msg.className = "error";
      msg.textContent = e.message;
    }
  };
  return h(
    "div",
    {},
    h("div", { class: "row" }, name, provider, key, h("button", { class: "primary", onclick: add }, "Añadir"), msg),
    customRow,
    h("p", { class: "muted" }, "La key se guarda cifrada como secreto con el nombre de la cuenta; nunca se vuelve a mostrar."),
  );
}

// --- Screens ---

/** First run, and the shortest way back to choosing models: passphrase → account → model. */
async function startScreen() {
  const [vault, accounts, agents] = await Promise.all([
    api("GET", "/secrets"),
    api("GET", "/accounts"),
    workspace() ? api("GET", `/agents?${qs({ workspace: workspace() })}`) : { agents: [] },
  ]);
  const def = agents.agents.find((a) => a.name === "default");
  const step = (n, title, done, body) => h("div", { class: "panel step" }, h("h3", {}, `${n}. ${title} `, done ? h("span", { class: "ok" }, "✓") : ""), body);
  render(
    h("h2", {}, "Empezar"),
    h("p", { class: "muted" }, "Se configura una vez y vale para todas las carpetas: luego abre ", h("code", {}, "mimi"), " en cualquiera."),
    step(1, "Frase de paso", vault.unlocked, vaultBox(vault, route)),
    step(
      2,
      "Cuentas",
      accounts.accounts.length > 0,
      h(
        "div",
        {},
        accounts.accounts.length
          ? h("ul", {}, accounts.accounts.map((a) => h("li", {}, h("strong", {}, a.name), ` · ${a.provider} · `, a.paused ? h("span", { class: "warn" }, "en pausa") : a.problem ? h("span", { class: "error" }, a.problem) : h("span", { class: "ok" }, "lista"))))
          : "",
        await accountForm(route),
      ),
    ),
    step(3, "Modelo del agente por defecto", Boolean(def?.model), await modelPicker({ name: "default", scope: def?.scope ?? "global", current: def, onSaved: () => setTimeout(route, 600) })),
    def?.model ? h("p", {}, "Listo. Escribe en el ", h("a", { href: "#/chat" }, "chat"), " o abre ", h("code", {}, "mimi"), " en una carpeta.") : "",
  );
}

const AGENT_TEMPLATE = `---
description: Qué hace este agente
model: cuenta/modelo
fallback: []
---
Prompt del agente.
`;

async function chatScreen(runId) {
  const agents = await api("GET", `/agents?${qs({ workspace: workspace() })}`).catch(() => ({ agents: [] }));
  const agentSel = h("select", {}, h("option", { value: "" }, "agente por defecto"), ...agents.agents.map((a) => h("option", { value: a.name }, `${a.name}${a.model ? ` · ${a.model}` : ""}`)));
  const list = h("div", { class: "chat" });
  const input = h("textarea", { rows: 3, placeholder: "Escribe… (Ctrl+Enter envía)" });
  const send = h("button", { class: "primary" }, "Enviar");
  const cancel = h("button", { class: "danger", disabled: true }, "Detener");
  const info = h("div", { class: "muted" });
  let streaming = null;
  let busy = false;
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
      else if (e.role === "toolResult") list.append(h("details", { class: "msg tool" }, h("summary", {}, `resultado de ${e.toolName ?? "herramienta"}`), h("pre", {}, short(e.text, 4000))));
    } else if (e.type === "approval") {
      list.append(approvalCard(e));
      list.lastChild.scrollIntoView({ block: "end" });
    } else if (e.type === "tool_start") add("tool", `→ ${e.name} ${short(JSON.stringify(e.args ?? {}), 200)}`);
    else if (e.type === "status") {
      setBusy(Boolean(e.busy));
      info.replaceChildren(statusEl(e.status), e.error ? h("span", { class: "error" }, ` ${e.error}`) : "");
      if (e.live === false) {
        info.append(" · sesión cerrada: el historial queda; para seguir, empieza un chat nuevo.");
        send.disabled = true;
      }
    } else if (e.type === "closed") {
      info.append(" · sesión cerrada.");
      send.disabled = true;
    }
  }

  async function start(confirmLocalOnlyOff = false) {
    const text = input.value.trim();
    if (!text) return;
    try {
      if (!runId) {
        const r = await api("POST", "/runs", { workspace: workspace(), agent: agentSel.value || undefined, input: text, confirmLocalOnlyOff });
        input.value = "";
        location.hash = `#/chat/${r.runId}`;
      } else {
        setBusy(true);
        await api("POST", `/runs/${runId}/messages`, { input: text });
        input.value = "";
      }
    } catch (e) {
      setBusy(false);
      if (e.data.error === "local_only_downgrade") {
        info.replaceChildren(
          h("span", { class: "warn" }, "El último run de este workspace era localOnly y este agente no lo es. "),
          h("button", { onclick: () => start(true) }, "Enviar igualmente a un modelo no local"),
        );
      } else if (Array.isArray(e.data.detail) && e.data.detail.some((d) => d.why === "almacén de secretos bloqueado")) {
        info.replaceChildren(vaultBox({ initialized: true, unlocked: false }, () => start()));
      } else if (["no_model_available", "agent_not_found", "agent_without_model"].includes(e.data.error)) {
        info.replaceChildren(h("span", { class: "error" }, e.message, " "), h("a", { href: "#/start" }, "Elegir modelo o cuenta"));
      } else info.replaceChildren(h("span", { class: "error" }, e.message));
    }
  }
  send.onclick = () => start();
  cancel.onclick = () => api("POST", `/runs/${runId}/cancel`).catch((e) => (info.textContent = e.message));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !busy) start();
  });

  const head = h("div", { class: "row" }, runId ? h("span", { class: "muted mono" }, runId) : agentSel, h("button", { onclick: () => (location.hash = "#/chat") }, "Nuevo chat"), runId ? h("a", { href: `#/runs/${runId}` }, "detalle") : "");
  render(h("h2", {}, "Chat"), head, list, input, h("div", { class: "row" }, send, cancel, info));

  if (runId) {
    const r = await api("GET", `/runs/${runId}`);
    if (r.run.agent) head.prepend(h("span", { class: "badge" }, r.run.agent), h("span", { class: "badge" }, `${r.run.account}/${r.run.model}`));
    for (const m of r.messages) {
      if (m.role === "toolResult") list.append(h("details", { class: "msg tool" }, h("summary", {}, "resultado de herramienta"), h("pre", {}, short(m.content, 4000))));
      else if (m.content) add(m.role === "user" ? "user" : "assistant", m.content);
    }
    if (r.live) for (const a of r.approvals.filter((x) => x.status === "pending").reverse()) list.append(approvalCard({ ...a, args: a.argsJson }));
    follow(`/runs/${runId}/events`, onEvent);
  }
  input.focus();
}

async function runsScreen() {
  const r = await api("GET", `/runs?${qs({ workspace: workspace() })}`);
  const rows = r.runs.map((run) =>
    h(
      "tr",
      { class: "link", onclick: () => (location.hash = `#/runs/${run.id}`) },
      h("td", { class: "muted" }, fmtDate(run.startedAt)),
      h("td", {}, statusEl(run.status)),
      h("td", {}, run.agent ?? run.title ?? ""),
      h("td", { class: "mono" }, run.account ? `${run.account}/${run.model}` : ""),
      h("td", {}, short(run.input, 100)),
    ),
  );
  render(
    h("h2", {}, "Historial"),
    h("div", { class: "row" }, h("button", { onclick: route }, "Actualizar"), h("span", { class: "muted" }, "Los 50 últimos de este workspace, del CLI y de la API.")),
    h("table", {}, h("tr", {}, ...["Inicio", "Estado", "Agente", "Modelo", "Entrada"].map((t) => h("th", {}, t))), rows),
  );
}

async function runScreen(id) {
  const r = await api("GET", `/runs/${id}`);
  const run = r.run;
  const out = h("pre", {}, run.output ?? "");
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
  ].filter(([, v]) => v !== "");
  const usage = r.usageEvents.reduce((a, u) => ({ input: a.input + u.inputTokens, output: a.output + u.outputTokens, cost: a.cost + (u.costUsd ?? 0) }), { input: 0, output: 0, cost: 0 });
  const actions = h("div", { class: "row" });
  if (r.live?.kind === "chat") actions.append(h("a", { href: `#/chat/${id}` }, "Abrir en el chat"));
  if (r.live?.busy) actions.append(h("button", { class: "danger", onclick: () => api("POST", `/runs/${id}/cancel`).then(() => setTimeout(route, 300)) }, "Cancelar"));

  render(
    h("h2", {}, run.title ?? `Run ${run.id}`),
    actions,
    h("table", { class: "panel" }, fields.map(([k, v]) => h("tr", {}, h("th", {}, k), h("td", {}, v)))),
    h("h3", {}, "Entrada"),
    h("pre", { class: "panel" }, run.input ?? ""),
    h("h3", {}, run.title?.startsWith("skill:") || run.title === "index" ? "Salida" : "Última respuesta"),
    h("div", { class: "panel" }, out),
    r.messages.length ? [h("h3", {}, `Mensajes (${r.messages.length})`), r.messages.map((m) => h("details", { class: "panel" }, h("summary", {}, `${m.seq}. ${m.role}  ${short(m.content, 80)}`), h("pre", {}, m.content ?? "")))] : "",
    r.toolCalls.length
      ? [
          h("h3", {}, `Herramientas (${r.toolCalls.length})`),
          h("table", {}, h("tr", {}, ...["Herramienta", "Estado", "ms", "Argumentos"].map((t) => h("th", {}, t))), r.toolCalls.map((t) => h("tr", {}, h("td", { class: "mono" }, t.toolName), h("td", {}, t.status), h("td", {}, t.durationMs ?? ""), h("td", {}, h("details", {}, h("summary", {}, short(t.argsJson, 60)), h("pre", {}, t.argsJson ?? "")))))),
        ]
      : "",
    r.approvals.length
      ? [
          h("h3", {}, `Aprobaciones (${r.approvals.length})`),
          h("table", {}, h("tr", {}, ...["Herramienta", "Estado", "Pedida", "Argumentos"].map((t) => h("th", {}, t))), r.approvals.map((a) => h("tr", {}, h("td", { class: "mono" }, a.toolName), h("td", {}, a.status), h("td", { class: "muted" }, fmtDate(a.requestedAt)), h("td", {}, h("pre", {}, short(a.argsJson, 300)))))),
        ]
      : "",
    r.usageEvents.length ? [h("h3", {}, "Uso"), h("div", { class: "panel mono" }, `${usage.input} tokens de entrada · ${usage.output} de salida · $${usage.cost.toFixed(4)}`)] : "",
  );

  // A skill or an index still running: its output arrives live.
  if (r.live && r.live.kind !== "chat") {
    follow(`/runs/${id}/events`, (e) => {
      if (e.type === "status" && e.log != null) out.textContent = e.log;
      if (e.type === "output") out.textContent += e.text;
      if (e.type === "status" && !e.busy) setTimeout(route, 300);
    });
  }
}

async function agentsScreen(scope, name) {
  const r = await api("GET", `/agents?${qs({ workspace: workspace() })}`);
  const newName = h("input", { placeholder: "nombre", size: 14 });
  const newScope = h("select", {}, h("option", { value: "workspace" }, "este workspace"), h("option", { value: "global" }, "global (~/.mimi)"));
  const side = h(
    "div",
    {},
    h("ul", { class: "list" }, r.agents.map((a) => h("li", {}, h("a", { href: `#/agents/${a.scope}/${a.name}`, class: a.name === name && a.scope === scope ? "active" : "" }, a.name, " ", h("span", { class: "badge" }, a.scope === "global" ? "global" : "ws"))))),
    h("h3", {}, "Nuevo"),
    h("div", { class: "row" }, newName, newScope, h("button", { onclick: () => newName.value && (location.hash = `#/agents/${newScope.value}/${newName.value}`) }, "Crear")),
    h("p", { class: "muted" }, "Uno del workspace sustituye entero al global del mismo nombre."),
  );
  if (!name) {
    render(h("h2", {}, "Agentes"), h("div", { class: "cols" }, side, h("p", { class: "muted" }, "Elige un agente.")));
    return;
  }
  const ref = { kind: "agent", scope, name, workspace: workspace() };
  const preview = h("div", { class: "panel" });
  const showPreview = async () => {
    try {
      const p = await api("GET", `/agents/${name}/preview?${qs({ workspace: workspace() })}`);
      preview.replaceChildren(
        h("div", { class: "mono" }, `modelo: ${p.model ?? "—"}   fallback: ${p.fallback.join(", ") || "—"}   localOnly: ${p.localOnly ? "sí" : "no"}`),
        h("div", { class: "mono" }, `middlewares: ${p.middlewares ? JSON.stringify(p.middlewares) : "los del workspace o los de por defecto"}`),
        h("h3", {}, "Lo que mimi añade al prompt de sistema de Pi"),
        h("pre", {}, p.appended),
        p.scope !== scope ? h("p", { class: "warn" }, `En este workspace se usa el agente ${p.scope === "global" ? "global" : "del workspace"} con este nombre.`) : "",
      );
    } catch (e) {
      preview.replaceChildren(h("span", { class: "muted" }, e.status === 404 ? "Guárdalo para ver la vista previa." : e.message));
    }
  };
  const editor = fileEditor(ref, { template: AGENT_TEMPLATE, onSaved: showPreview });
  const current = r.agents.find((a) => a.name === name && a.scope === scope);
  const picker = await modelPicker({ name, scope, current, onSaved: () => (editor.load(), showPreview()) });
  const del = confirmButton("Borrar", async () => {
    await api("DELETE", "/files", { ...ref, hash: editor.hash });
    location.hash = "#/agents";
  });
  render(
    h("h2", {}, `Agente ${name} `, h("span", { class: "badge" }, scope === "global" ? "~/.mimi/agents" : ".mimi/agents")),
    h("div", { class: "cols" }, side, h("div", {}, picker, h("h3", {}, "Archivo"), editor.el, h("div", { class: "row" }, del), h("h3", {}, "Vista previa"), preview)),
  );
  showPreview();
}

const WS_TABS = {
  config: { label: ".mimi/config.json", kind: "workspace-config", template: '{\n  "agent": "default"\n}\n', help: "Agente por defecto, localOnly, reasignación de cuentas por proveedor y middlewares." },
  "agents-md": { label: "AGENTS.md", kind: "agents-md", help: "Instrucciones del proyecto. Las escribes tú; Pi las carga en cada sesión." },
  notes: { label: ".mimi/notes.md", kind: "notes", help: "Lo que anota el agente. Selecciona un trozo y promuévelo a AGENTS.md." },
  mcp: { label: ".pi/mcp.json", kind: "mcp", template: '{\n  "mcpServers": {}\n}\n', help: 'Servidores MCP del proyecto. Sin "exposure", mimi los usa en "deferred" (el modelo los busca con tool_search).' },
};

async function workspaceScreen(tab = "config") {
  const t = WS_TABS[tab] ?? WS_TABS.config;
  const editor = fileEditor({ kind: t.kind, workspace: workspace() }, { template: t.template ?? "" });
  const extra = h("div", { class: "row" });
  if (t.kind === "notes") {
    const msg = h("span", { class: "muted" });
    extra.append(
      h(
        "button",
        {
          onclick: async () => {
            const a = editor.area;
            const sel = a.value.slice(a.selectionStart, a.selectionEnd);
            if (!sel.trim()) return (msg.textContent = "Selecciona primero el texto que quieres promover.");
            try {
              const target = await api("GET", `/files?${qs({ kind: "agents-md", workspace: workspace() })}`);
              const joined = target.content.replace(/\n*$/, "") + (target.content ? "\n\n" : "") + sel.trim() + "\n";
              await api("PUT", "/files", { kind: "agents-md", workspace: workspace(), content: joined, hash: target.hash });
              a.value = a.value.slice(0, a.selectionStart) + a.value.slice(a.selectionEnd);
              await editor.save();
              msg.textContent = "Añadido a AGENTS.md y quitado de las notas.";
            } catch (e) {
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
    h("h2", {}, "Workspace"),
    h("div", { class: "tabs" }, Object.entries(WS_TABS).map(([k, v]) => h("a", { href: `#/workspace/${k}`, class: k === tab ? "active" : "" }, v.label))),
    h("p", { class: "muted" }, t.help),
    editor.el,
    extra,
  );
}

async function skillsScreen(scope, folder) {
  if (folder) {
    const editor = fileEditor({ kind: "skill", scope, name: folder, workspace: workspace() });
    render(h("h2", {}, `Skill ${folder} `, h("span", { class: "badge" }, scope === "global" ? "~/.mimi/steps" : ".pi/skills")), h("p", {}, h("a", { href: "#/skills" }, "← skills")), editor.el);
    return;
  }
  const r = await api("GET", `/skills?${qs({ workspace: workspace() })}`);
  const rows = r.skills.map((s) => {
    const args = h("input", { placeholder: "argumentos", size: 18 });
    const msg = h("span", { class: "error" });
    const run = async () => {
      try {
        const x = await api("POST", `/skills/${s.name}/run`, { workspace: workspace(), args: args.value.trim() ? args.value.trim().split(/\s+/) : [] });
        location.hash = `#/runs/${x.runId}`;
      } catch (e) {
        msg.textContent = e.message;
      }
    };
    return h(
      "tr",
      {},
      h("td", {}, h("a", { href: `#/skills/${s.scope === "steps" ? "global" : "workspace"}/${s.folder}` }, s.name)),
      h("td", {}, h("span", { class: "badge" }, s.scope === "steps" ? "~/.mimi/steps" : ".pi/skills")),
      h("td", {}, s.description),
      h("td", {}, s.run ? h("div", { class: "row" }, args, h("button", { onclick: run }, "Ejecutar"), msg) : h("span", { class: "muted" }, "sin script")),
    );
  });
  const proposals = r.proposals.map((p) => {
    const act = (action) => api("POST", `/proposals/${p.folder}/${action}`, { workspace: workspace() }).then(route, (e) => alertRow.replaceChildren(h("span", { class: "error" }, e.message)));
    const alertRow = h("span");
    return h("tr", {}, h("td", {}, p.name), h("td", {}, p.description), h("td", { class: "mono" }, p.run ?? ""), h("td", {}, h("div", { class: "row" }, h("button", { class: "primary", onclick: () => act("approve") }, "Aprobar"), confirmButton("Rechazar", () => act("reject")), alertRow)));
  });
  render(
    h("h2", {}, "Skills"),
    h("p", { class: "muted" }, "Un script se ejecuta sin modelo (0 tokens) y queda en el historial, igual que mimi run."),
    rows.length ? h("table", {}, h("tr", {}, ...["Nombre", "Dónde", "Descripción", "Ejecutar"].map((t) => h("th", {}, t))), rows) : h("p", { class: "muted" }, "No hay skills en .pi/skills ni en ~/.mimi/steps."),
    h("h3", {}, "Propuestas del agente"),
    proposals.length ? h("table", {}, h("tr", {}, ...["Nombre", "Descripción", "Script", ""].map((t) => h("th", {}, t))), proposals) : h("p", { class: "muted" }, "Ninguna pendiente."),
  );
}

async function accountsScreen() {
  const table = h("div");
  const loadTable = async () => {
    try {
      const [r, u] = await Promise.all([api("GET", "/accounts"), api("GET", "/usage")]);
      const spend = Object.fromEntries(u.accounts.map((a) => [a.name, a]));
      const toggle = async (a) => {
        const f = await api("GET", `/files?${qs({ kind: "accounts" })}`);
        const data = JSON.parse(f.content);
        if (a.paused) delete data[a.name].paused;
        else data[a.name].paused = true;
        await api("PUT", "/files", { kind: "accounts", content: JSON.stringify(data, null, 2) + "\n", hash: f.hash });
        await editor.load();
        await loadTable();
      };
      table.replaceChildren(
        h(
          "table",
          {},
          h("tr", {}, ...["Cuenta", "Proveedor", "Credencial", "Endpoint", "Estado", "Este mes", ""].map((t) => h("th", {}, t))),
          r.accounts.map((a) =>
            h(
              "tr",
              {},
              h("td", {}, a.name),
              h("td", {}, a.provider),
              h("td", { class: "mono" }, a.auth),
              h("td", { class: "mono" }, a.baseUrl ?? "catálogo de Pi", a.local ? h("span", { class: "badge" }, "local") : ""),
              h("td", {}, a.paused ? h("span", { class: "warn" }, "en pausa") : a.problem ? h("span", { class: "error" }, a.problem) : h("span", { class: "ok" }, "lista")),
              h("td", {}, spendCell(spend[a.name])),
              h("td", {}, h("button", { onclick: () => toggle(a) }, a.paused ? "Reanudar" : "Pausar")),
            ),
          ),
        ),
      );
    } catch (e) {
      table.replaceChildren(h("p", { class: "error" }, e.message));
    }
  };
  const editor = fileEditor({ kind: "accounts" }, { template: "{\n}\n", onSaved: loadTable });
  render(
    h("h2", {}, "Cuentas"),
    table,
    h("h3", {}, "Añadir"),
    await accountForm(() => (editor.load(), loadTable())),
    h("h3", {}, "~/.mimi/accounts.json"),
    h("p", { class: "muted" }, 'Sin secretos: "auth" es secret:<nombre>, env:<VARIABLE>, pi-login o none. Los modelos de un agente se escriben cuenta/modelo.'),
    editor.el,
  );
  loadTable();
}

async function secretsScreen() {
  const r = await api("GET", "/secrets");
  if (!r.initialized) {
    render(h("h2", {}, "Secretos"), vaultBox(r, route));
    return;
  }
  const name = h("input", { placeholder: "nombre" });
  const value = h("input", { type: "password", placeholder: "valor", autocomplete: "off", size: 40 });
  const msg = h("span");
  const save = async () => {
    try {
      await api("PUT", `/secrets/${name.value.trim()}`, { value: value.value });
      value.value = "";
      msg.className = "ok";
      msg.textContent = `Guardado ${name.value.trim()}.`;
      setTimeout(route, 800);
    } catch (e) {
      msg.className = "error";
      msg.textContent = e.message;
    }
  };
  render(
    h("h2", {}, "Secretos"),
    h("p", { class: "muted" }, "Cifrados con age post-cuántico en ~/.mimi/secrets/. Se pueden escribir, rotar y quitar; nunca leer."),
    vaultBox(r, route),
    h(
      "table",
      {},
      h("tr", {}, h("th", {}, "Nombre"), h("th", {}, "")),
      r.names.map((n) =>
        h(
          "tr",
          {},
          h("td", { class: "mono" }, n),
          h(
            "td",
            {},
            h("div", { class: "row" }, h("button", { onclick: () => ((name.value = n), value.focus()) }, "Rotar"), confirmButton("Quitar", () => api("DELETE", `/secrets/${n}`).then(route))),
          ),
        ),
      ),
    ),
    h("h3", {}, "Escribir o rotar"),
    h("div", { class: "row" }, name, value, h("button", { class: "primary", onclick: save }, "Guardar"), msg),
  );
}

function spendCell(a) {
  if (!a) return "";
  const s = a.spend;
  return h(
    "div",
    {},
    meter(s.costUsd, a.limits?.monthlyUsd, money),
    a.limits?.monthlyTokens != null ? meter(s.tokens, a.limits.monthlyTokens, tokens) : h("div", { class: "muted" }, `${tokens(s.tokens)} tokens · ${s.requests} respuestas${s.errors ? ` · ${s.errors} errores` : ""}`),
  );
}

async function usageScreen(ym) {
  const now = new Date();
  ym ??= `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const r = await api("GET", `/usage?${qs({ month: ym })}`);
  const monthInput = h("input", { type: "month", value: ym, onchange: () => (location.hash = `#/usage/${monthInput.value}`) });
  const total = r.accounts.reduce((t, a) => ({ cost: t.cost + a.spend.costUsd, tokens: t.tokens + a.spend.tokens }), { cost: 0, tokens: 0 });

  const budgetRow = (w) => {
    const usd = h("input", { type: "number", min: "0", step: "0.01", placeholder: "USD", value: w.budget?.monthlyUsd ?? "", class: "num" });
    const tok = h("input", { type: "number", min: "0", step: "1000", placeholder: "tokens", value: w.budget?.monthlyTokens ?? "", class: "num" });
    const msg = h("span");
    const save = () =>
      api("PUT", `/workspaces/${w.id}/budget`, { monthlyUsd: usd.value, monthlyTokens: tok.value }).then(
        () => setTimeout(route, 300),
        (e) => ((msg.className = "error"), (msg.textContent = e.message)),
      );
    return h(
      "tr",
      {},
      h("td", { title: w.path }, w.name),
      h("td", {}, meter(w.spend.costUsd, w.budget?.monthlyUsd, money)),
      h("td", {}, meter(w.spend.tokens, w.budget?.monthlyTokens, tokens)),
      h("td", {}, h("div", { class: "row" }, usd, tok, h("button", { onclick: save }, "Guardar"), msg)),
    );
  };

  render(
    h("h2", {}, "Gasto"),
    h("div", { class: "row" }, monthInput, h("span", { class: "muted" }, `Total: ${money(total.cost)} · ${tokens(total.tokens)} tokens`)),
    h("p", { class: "muted" }, "El coste sale del catálogo de Pi o del campo cost de los modelos de la cuenta; las cuentas gratuitas o de suscripción pueden mostrar $0 o un coste equivalente. Superar un límite de cuenta pasa al siguiente modelo de la cadena; agotar el presupuesto de un workspace detiene sus runs."),
    h("h3", {}, "Por cuenta"),
    h(
      "table",
      {},
      h("tr", {}, ...["Cuenta", "Coste", "Tokens", "Respuestas"].map((t) => h("th", {}, t))),
      r.accounts.map((a) =>
        h(
          "tr",
          {},
          h("td", {}, a.name, " ", a.paused ? h("span", { class: "badge" }, "en pausa") : "", a.known ? "" : h("span", { class: "badge" }, "ya no existe")),
          h("td", {}, meter(a.spend.costUsd, a.limits?.monthlyUsd, money)),
          h("td", {}, meter(a.spend.tokens, a.limits?.monthlyTokens, tokens)),
          h("td", {}, `${a.spend.requests}${a.spend.errors ? ` (${a.spend.errors} errores)` : ""}`),
        ),
      ),
    ),
    h("p", { class: "muted" }, "Los límites de cuenta (limits.monthlyUsd, limits.monthlyTokens) se editan en Cuentas."),
    h("h3", {}, "Por workspace"),
    h("table", {}, h("tr", {}, ...["Workspace", "Coste", "Tokens", "Presupuesto mensual (vacío: sin límite)"].map((t) => h("th", {}, t))), r.workspaces.map(budgetRow)),
  );
}

const RAG_TEMPLATE = `{
  "sources": ["refs/**/*.pdf", "notas/**/*.md"],
  "chunk": { "strategy": "markdown-headings", "maxTokens": 800, "overlap": 100 },
  "retrieve": { "mode": "grep", "topK": 8 }
}
`;

async function ragScreen() {
  const r = await api("GET", `/rag?${qs({ workspace: workspace() })}`);
  const st = r.status;
  const msg = h("span", { class: "error" });
  const index = (full) =>
    api("POST", "/rag/index", { workspace: workspace(), full }).then(
      (x) => (location.hash = `#/runs/${x.runId}`),
      (e) => (msg.textContent = e.message),
    );
  const status = !r.configured
    ? h("p", { class: "muted" }, "Esta carpeta no tiene .mimi/rag.json. Créalo abajo: qué archivos (sources), cómo trocearlos y cómo buscar.")
    : !st.indexed
      ? h("p", { class: "warn" }, "Aún no hay índice.")
      : h(
          "div",
          { class: "panel mono" },
          `${st.files} archivos · ${st.chunks} fragmentos · ${st.embedded} con embedding${st.embed ? ` (${st.embed})` : ""} · indexado ${fmtDate(st.indexedAt)}`,
          st.failed.length ? h("details", {}, h("summary", { class: "error" }, `${st.failed.length} archivos con error`), h("pre", {}, st.failed.map((f) => `${f.path}: ${f.error}`).join("\n"))) : "",
        );

  const q = h("input", { placeholder: "buscar en los documentos…", size: 50 });
  const mode = h("select", {}, h("option", { value: "" }, "modo de rag.json"), ...["grep", "vector", "hybrid"].map((m) => h("option", { value: m }, m)));
  const results = h("div");
  const search = async () => {
    if (!q.value.trim()) return;
    try {
      const x = await api("GET", `/rag/search?${qs({ workspace: workspace(), q: q.value, mode: mode.value })}`);
      results.replaceChildren(
        h("p", { class: "muted" }, `${x.hits.length} resultados · ${x.mode}`, x.note ? h("span", { class: "warn" }, ` · ${x.note}`) : ""),
        ...x.hits.map((hit, i) => h("details", { class: "panel", open: i === 0 }, h("summary", {}, `[${i + 1}] ${hit.citation}`, h("span", { class: "muted" }, `  ${hit.score.toFixed(3)}`)), h("pre", {}, hit.text))),
      );
    } catch (e) {
      results.replaceChildren(h("p", { class: "error" }, e.data.error === "rag_not_indexed" ? "Aún no hay índice: pulsa Indexar." : e.message));
    }
  };
  q.addEventListener("keydown", (e) => e.key === "Enter" && search());

  render(
    h("h2", {}, "Documentos"),
    h("p", { class: "muted" }, "El agente busca aquí con la herramienta search y cita archivo y página. Indexar solo procesa lo que cambió; los embeddings gastan de la cuenta indicada en embed."),
    status,
    r.configured ? h("div", { class: "row" }, h("button", { class: "primary", onclick: () => index(false) }, "Indexar"), h("button", { onclick: () => index(true) }, "Reindexar todo"), msg) : "",
    r.configured ? [h("h3", {}, "Buscar (sin modelo en modo grep)"), h("div", { class: "row" }, q, mode, h("button", { onclick: search }, "Buscar")), results] : "",
    h("h3", {}, ".mimi/rag.json"),
    fileEditor({ kind: "rag", workspace: workspace() }, { template: RAG_TEMPLATE, onSaved: () => setTimeout(route, 300) }).el,
  );
}

// --- Folder context: what /init found and what it proposes ---

const STATE_LABEL = { empty: "carpeta vacía", code: "código sin contexto de IA", context: "con contexto de IA" };
const TEMPLATE_LABEL = { lab: "laboratorio", dev: "desarrollo", audio: "audio" };

async function contextScreen() {
  const r = await api("GET", `/context?${qs({ workspace: workspace() })}`);
  const inv = r.inventory;
  const p = r.proposal;
  const msg = h("span", { class: "error" });
  const tpl = h("select", {}, ...["lab", "dev", "audio"].map((t) => h("option", { value: t, selected: t === inv.template.template }, TEMPLATE_LABEL[t])));
  const init = () =>
    api("POST", "/runs", { workspace: workspace(), input: `/init ${tpl.value}` }).then(
      (x) => (location.hash = `#/chat/${x.runId}`),
      (e) => (msg.textContent = e.message),
    );
  const act = (action) =>
    api("POST", `/context/${action}`, { workspace: workspace() }).then(
      (x) => (x.written.length ? alert(`Escrito: ${x.written.join(", ")}`) : null, route()),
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
    ? h(
        "div",
        { class: "panel" },
        h("p", { class: r.check.ok ? "ok" : "error" }, `${inv.contextHere}: ${r.check.citations} citas verificadas${r.check.ok ? ", sin problemas" : ""}`),
        r.check.problems.map((x) => h("p", { class: "error" }, x)),
        r.check.notes.map((x) => h("p", { class: "warn" }, x)),
      )
    : null;
  const proposal = p
    ? h(
        "div",
        { class: "panel" },
        h("p", {}, `${p.mode === "append" ? "Añadir al final de" : "Crear"} `, h("code", {}, p.target), h("span", { class: "muted" }, ` · ${fmtDate(p.createdAt)}`)),
        p.template.length ? h("ul", {}, p.template.map((f) => h("li", {}, h("code", {}, f.path), " ", h("span", { class: f.exists ? "muted" : "" }, f.exists ? "ya existe, no se toca" : f.why)))) : "",
        p.check ? h("p", { class: p.check.problems.length ? "error" : "ok" }, `Verificación: ${p.check.citations} citas${p.check.problems.length ? ` · ${p.check.problems.join("; ")}` : " correctas"}`) : "",
        p.check?.notes.length ? h("p", { class: "warn" }, p.check.notes.join(" · ")) : "",
        p.review ? h("details", { open: p.review !== "OK" }, h("summary", {}, "Revisión por otro modelo"), h("pre", {}, p.review)) : "",
        p.text ? h("details", { open: true }, h("summary", {}, "Texto (edítalo en .mimi/context-proposal/context.md antes de aprobar si quieres)"), h("pre", {}, p.text)) : h("p", { class: "muted" }, "Sin texto todavía: el agente lo está redactando, o falló (mira el chat)."),
        h("div", { class: "row" }, h("button", { class: "primary", onclick: () => act("approve") }, "Aprobar y escribir"), confirmButton("Descartar", () => act("reject")), msg),
      )
    : null;
  render(
    h("h2", {}, "Contexto"),
    h("p", { class: "muted" }, "Lo que el agente sabe de esta carpeta al empezar: el archivo de contexto que carga Pi (AGENTS.md o CLAUDE.md) y los de las carpetas superiores. El inventario se hace sin modelo; el borrador lo escribe el agente, se verifica contra los archivos y lo revisa otro modelo. Nada se escribe sin tu aprobación."),
    h("table", {}, facts.map(([k, v]) => h("tr", {}, h("th", {}, k), h("td", {}, v)))),
    check,
    h("h3", {}, "Propuesta de /init"),
    proposal ?? h("p", { class: "muted" }, "Ninguna pendiente."),
    h("h3", {}, inv.state === "context" ? "Completar el contexto" : "Preparar la carpeta"),
    h("p", { class: "muted" }, inv.state === "empty" ? "Carpeta vacía: aquí se crea un esqueleto con huecos. La entrevista completa está en la terminal (mimi init)." : "Abre un chat que lanza /init: el agente lee los archivos clave y deja una propuesta aquí."),
    h("div", { class: "row" }, tpl, h("button", { class: p ? "" : "primary", onclick: init }, p ? "Volver a lanzar /init" : "Lanzar /init"), p ? "" : msg),
  );
}

// --- Shell: token, workspaces, router ---

function showLogin() {
  const input = h("input", { type: "password", placeholder: "token", size: 40 });
  render(
    h("h2", {}, "Token"),
    h("p", {}, "Abre el enlace que imprime la API al arrancar (", h("code", {}, "…/#token=…"), "), o pega aquí el token."),
    h("div", { class: "row" }, input, h("button", { class: "primary", onclick: () => (localStorage.setItem("mimi.token", input.value.trim()), start()) }, "Entrar")),
  );
}

async function loadWorkspaces() {
  const r = await api("GET", "/workspaces");
  const saved = localStorage.getItem("mimi.workspace");
  wsSelect.replaceChildren(...r.workspaces.map((w) => h("option", { value: w.id, title: w.path, selected: w.id === saved }, w.name)));
  return r.workspaces.length;
}
wsSelect.addEventListener("change", () => {
  localStorage.setItem("mimi.workspace", wsSelect.value);
  route();
});

const NEEDS_WORKSPACE = new Set(["chat", "runs", "agents", "workspace", "context", "skills", "rag"]);

/** Nothing to chat with yet (no account, or no model for the default agent): the first screen is Empezar. */
async function needsSetup() {
  const [accounts, agents] = await Promise.all([api("GET", "/accounts"), workspace() ? api("GET", `/agents?${qs({ workspace: workspace() })}`) : { agents: [] }]);
  return !accounts.accounts.length || !agents.agents.some((a) => a.name === "default" && a.model);
}

async function route() {
  for (const fn of cleanups.splice(0)) fn();
  if (!location.hash.replace(/^#\/?/, "")) {
    location.replace((await needsSetup().catch(() => false)) ? "#/start" : "#/chat");
    return;
  }
  const [screen = "chat", a, b] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  for (const link of document.querySelectorAll("nav a")) link.classList.toggle("active", link.getAttribute("href").split("/")[1] === screen);
  if (NEEDS_WORKSPACE.has(screen) && !workspace()) {
    render(h("h2", {}, "Sin workspaces"), h("p", {}, "Abre ", h("code", {}, "mimi"), " una vez en una carpeta para registrarla, y recarga."));
    return;
  }
  try {
    if (screen === "start") await startScreen();
    else if (screen === "chat") await chatScreen(a);
    else if (screen === "runs") await (a ? runScreen(a) : runsScreen());
    else if (screen === "agents") await agentsScreen(a, b);
    else if (screen === "workspace") await workspaceScreen(a);
    else if (screen === "skills") await skillsScreen(a, b);
    else if (screen === "accounts") await accountsScreen();
    else if (screen === "usage") await usageScreen(a);
    else if (screen === "rag") await ragScreen();
    else if (screen === "context") await contextScreen();
    else if (screen === "secrets") await secretsScreen();
    else location.hash = "#/chat";
  } catch (e) {
    if (e.status !== 401) render(h("p", { class: "error" }, e.message));
  }
}

async function start() {
  try {
    await loadWorkspaces();
  } catch {
    return; // 401: showLogin is on screen
  }
  window.onhashchange = route;
  route();
}

start();
