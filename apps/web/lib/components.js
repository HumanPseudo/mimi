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
  const fallback = h(
    "select",
    { id: fbId, multiple: true, size: 4, title: "Ctrl+clic para elegir varios, en orden de preferencia" },
    options((ref) => (current?.fallback ?? []).includes(ref)),
  );
  const msg = h("span", { "aria-live": "polite" });
  const save = async () => {
    if (!model.value) {
      msg.className = "error";
      msg.textContent = "elige un modelo";
      return;
    }
    try {
      const fb = [...fallback.selectedOptions].map((o) => o.value).filter((v) => v !== model.value);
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
    h("div", { class: "field" }, h("label", { htmlFor: modelId, class: "field-label" }, "Modelo"), model),
    h("div", { class: "field" }, h("label", { htmlFor: fbId, class: "field-label" }, "Si falla (fallback)"), fallback, h("p", { class: "muted field-hint" }, "Opcional: los siguientes de la cadena (429, caída, límite). Ctrl+clic para elegir varios.")),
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
