import { h } from "./dom.js";
import { api, qs } from "./api.js";

// --- File editor: hash locking, validation errors, versions, external changes ---
export function fileEditor(ref, { template = "", onSaved, rows, onLeave } = {}) {
  let hash = null;
  let saved = "";
  const area = h("textarea", { class: "code", spellcheck: "false", rows: rows ?? 18, "aria-label": "Contenido del archivo" });
  const msg = h("div", { class: "muted editor-msg", "aria-live": "polite" });
  const versions = h(
    "select",
    { class: "editor-versions", onchange: () => loadVersion(), "aria-label": "Versiones anteriores" },
    h("option", { value: "" }, "Versiones anteriores…"),
  );
  const dirty = () => area.value !== saved;
  const say = (text, cls = "muted") => {
    msg.className = `editor-msg ${cls}`;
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
      ...v.versions.map((x) =>
        h("option", { value: x.id }, `${x.id.replace(/T(\d\d)-(\d\d)-(\d\d).*/, " $1:$2:$3")} (${x.bytes} B)`),
      ),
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
  const dispose = () => {
    clearInterval(timer);
    window.removeEventListener("focus", check);
  };
  if (onLeave) onLeave(dispose);

  area.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "s") {
      e.preventDefault();
      save();
    }
  });

  const el = h(
    "div",
    { class: "editor" },
    area,
    h("div", { class: "row editor-actions" },
      h("button", { type: "button", class: "primary", onclick: save }, "Guardar"),
      h("button", { type: "button", class: "ghost", onclick: () => load() }, "Recargar"),
      versions,
    ),
    msg,
  );
  load().catch((e) => say(e.message, "error"));
  return { el, area, save, load, get hash() { return hash; }, dispose };
}
