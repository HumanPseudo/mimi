import { h } from "./dom.js";
import { api, qs } from "./api.js";

/** Create or unlock the passphrase-protected identity, or say it is ready. */
export function vaultBox(state, onDone) {
  const msg = h("span", { "aria-live": "polite" });
  const fail = (e) => {
    msg.className = "error";
    msg.textContent = e.message;
  };
  if (state.unlocked) return h("p", { class: "ok vault-ready" }, "Frase de paso lista: los secretos se pueden usar.");

  const p1 = h("input", {
    type: "password",
    placeholder: "frase de paso",
    autocomplete: "new-password",
    size: 28,
    "aria-label": "Frase de paso",
  });

  if (!state.initialized) {
    const p2 = h("input", {
      type: "password",
      placeholder: "repítela",
      autocomplete: "new-password",
      size: 28,
      "aria-label": "Repetir frase de paso",
    });
    const create = async () => {
      if (p1.value !== p2.value) return fail(new Error("no coinciden"));
      if (p1.value.length < 8) return fail(new Error("mínimo 8 caracteres"));
      await api("POST", "/vault/init", { passphrase: p1.value }).then(onDone, fail);
    };
    return h(
      "div",
      { class: "vault-box" },
      h("p", { class: "muted" }, "Protege las keys de tus cuentas (cifradas con age post-cuántico en ~/.mimi). Guárdala bien: sin ella se pierden los secretos."),
      h("div", { class: "row" }, p1, p2, h("button", { type: "button", class: "primary", onclick: create }, "Crear"), msg),
    );
  }

  const unlock = () =>
    api("POST", "/vault/unlock", { passphrase: p1.value }).then(onDone, (e) =>
      fail(e.status === 422 ? new Error("frase de paso incorrecta") : e),
    );
  p1.addEventListener("keydown", (e) => e.key === "Enter" && unlock());
  return h(
    "div",
    { class: "vault-box" },
    h("p", { class: "muted" }, "Desbloquea los secretos para este dashboard (se queda abierto hasta cerrarlo)."),
    h("div", { class: "row" }, p1, h("button", { type: "button", class: "primary", onclick: unlock }, "Desbloquear"), msg),
  );
}

/** Model and fallback of an agent, from the models of your accounts. */
export async function modelPicker({ name, scope, current, onSaved, workspace }) {
  const r = await api("GET", "/models");
  if (!r.models.length) {
    return h("p", { class: "muted" }, "Aún no hay modelos: añade una cuenta en ", h("a", { href: "#/start" }, "Empezar"), " o en Cuentas.");
  }
  const byAccount = Object.groupBy(r.models, (m) => m.account);
  const options = (selected) =>
    Object.entries(byAccount).map(([account, models]) =>
      h(
        "optgroup",
        { label: account + (models[0].paused ? " (en pausa)" : "") },
        models.map((m) => h("option", { value: m.ref, selected: selected(m.ref) }, m.name === m.id ? m.id : `${m.name} · ${m.id}`)),
      ),
    );
  const modelId = `model-${name}-${Math.random().toString(36).slice(2, 7)}`;
  const fbId = `fallback-${name}-${Math.random().toString(36).slice(2, 7)}`;
  const model = h("select", { id: modelId }, h("option", { value: "" }, "elige un modelo…"), options((ref) => ref === current?.model));
  // Fallback is an ordered list: the first one is tried first, so order is the whole point.
  const chosen = [...(current?.fallback ?? [])];
  const label = (ref) => r.models.find((m) => m.ref === ref)?.name ?? ref;
  const fbList = h("ol", { class: "fallback-list" });
  const add = h("select", { id: fbId }, h("option", { value: "" }, "añadir un modelo de respaldo…"), options(() => false));
  const drawFallback = () => {
    fbList.replaceChildren(
      ...chosen.map((ref, i) =>
        h("li", {},
          h("span", { class: "fallback-name" }, label(ref), h("span", { class: "mono muted small" }, ref)),
          h("button", { type: "button", class: "ghost small-btn", disabled: i === 0, "aria-label": `Subir ${ref}`, onclick: () => (chosen.splice(i - 1, 0, ...chosen.splice(i, 1)), drawFallback()) }, "Subir"),
          h("button", { type: "button", class: "ghost small-btn", "aria-label": `Quitar ${ref}`, onclick: () => (chosen.splice(i, 1), drawFallback()) }, "Quitar"),
        ),
      ),
    );
    fbList.hidden = !chosen.length;
  };
  add.addEventListener("change", () => {
    if (add.value && !chosen.includes(add.value)) chosen.push(add.value);
    add.value = "";
    drawFallback();
  });
  drawFallback();
  const msg = h("span", { "aria-live": "polite" });
  const save = async () => {
    if (!model.value) {
      msg.className = "error";
      msg.textContent = "elige un modelo";
      return;
    }
    try {
      const fb = chosen.filter((v) => v !== model.value);
      const ws = typeof workspace === 'function' ? workspace() : workspace;
      await api("PUT", `/agents/${name}/model`, { scope, workspace: ws, model: model.value, fallback: fb });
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
    { class: "panel model-picker" },
    h("div", { class: "field" }, h("label", { htmlFor: modelId, class: "field-label" }, "Principal"), model),
    h("div", { class: "field" },
      h("label", { htmlFor: fbId, class: "field-label" }, "Si falla, probar en este orden"),
      fbList,
      add,
      h("p", { class: "muted field-hint" }, "Opcional. Se usan cuando el modelo principal da error, está caído o pasa su límite."),
    ),
    h("div", { class: "row" }, h("button", { type: "button", class: "primary", onclick: save }, "Guardar"), msg),
  );
}

/** Add an account: a provider of Pi's catalog, or any OpenAI-compatible endpoint. */
export async function accountForm(onDone) {
  const r = await api("GET", "/models");
  const vault = await api("GET", "/secrets");
  const name = h("input", { placeholder: "nombre (p. ej. nvidia)", size: 18, "aria-label": "Nombre de la cuenta" });
  const provider = h(
    "select",
    { onchange: () => sync(), "aria-label": "Proveedor" },
    h("option", { value: "" }, "proveedor…"),
    r.providers.map((p) => h("option", { value: p.id }, `${p.id} (${p.models} modelos)`)),
    h("option", { value: "custom" }, "otro endpoint compatible con OpenAI (Ollama, llama.cpp…)"),
  );
  const custom = h("input", { placeholder: "nombre del proveedor (p. ej. ollama)", size: 22, "aria-label": "Proveedor personalizado" });
  const baseUrl = h("input", { placeholder: "http://127.0.0.1:11434/v1", size: 30, "aria-label": "Base URL" });
  const models = h("input", { placeholder: "modelos, separados por comas", size: 30, "aria-label": "Modelos disponibles" });
  const key = h("input", { type: "password", placeholder: "API key (vacía si no hace falta)", autocomplete: "off", size: 34, "aria-label": "API key" });
  const customRow = h("div", { class: "row custom-endpoint" }, custom, baseUrl, models);
  const msg = h("span", { "aria-live": "polite" });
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
      msg.className = "ok";
      msg.textContent = "Cuenta añadida.";
      onDone?.();
    } catch (e) {
      msg.className = "error";
      msg.textContent = e.message;
    }
  };
  return h(
    "div",
    { class: "account-form" },
    h("div", { class: "row" }, name, provider, key, h("button", { type: "button", class: "primary", onclick: add }, "Añadir"), msg),
    customRow,
    h("p", { class: "muted" }, "La key se guarda cifrada como secreto con el nombre de la cuenta; nunca se vuelve a mostrar."),
  );
}

/**
 * A list to pick an item from (agents, chains): name, scope and one line about
 * each. `wide` when nothing is open (it is the page), compact beside an open one.
 */
export function pickList(items, { active, wide = false }) {
  return h("ul", { class: `pick-list ${wide ? "wide" : ""}` },
    items.map((it) =>
      h("li", {},
        h("a", { href: it.href, class: `pick-item ${it.key === active ? "active" : ""}`, "aria-current": it.key === active ? "page" : null },
          h("span", { class: "pick-head" },
            h("span", { class: "pick-name" }, it.name),
            ...(it.flags ?? []).map(([text, cls]) => h("span", { class: `badge ${cls ?? ""}` }, text)),
            h("span", { class: "pick-scope" }, it.scope === "global" ? "global" : "workspace"),
          ),
          it.about ? h("span", { class: "pick-about" }, it.about) : "",
          wide && it.detail ? h("span", { class: "pick-detail mono" }, it.detail) : "",
        ),
      ),
    ),
  );
}

/** "Nuevo …": a name and where it lives; opens the editor of a file that does not exist yet. */
export function newItemForm({ label, summary = `Nuevo ${label}`, base, defaultScope = "workspace" }) {
  const name = h("input", { placeholder: "nombre", size: 16, "aria-label": `Nombre de ${label}`, pattern: "[a-z0-9-]+" });
  const scope = h("select", { "aria-label": "Dónde se guarda" },
    h("option", { value: "workspace", selected: defaultScope === "workspace" }, "en este workspace"),
    h("option", { value: "global", selected: defaultScope === "global" }, "global, para todos"),
  );
  const go = () => {
    const n = name.value.trim().toLowerCase();
    if (n) location.hash = `${base}/${scope.value}/${n}`;
  };
  name.addEventListener("keydown", (e) => e.key === "Enter" && go());
  return h("details", { class: "new-item" },
    h("summary", { class: "btn-link" }, summary),
    h("div", { class: "new-item-form" }, name, scope, h("button", { type: "button", class: "primary", onclick: go }, "Crear")),
  );
}
