import { h } from "./dom.js";
import { api } from "./api.js";

export const fmtDate = (d) => (d ? new Date(d).toLocaleString() : "");

/** "hace 5 min", "hoy 19:58", "ayer 08:10", "12 dic": what you need to find a run again. */
export function when(d) {
  if (!d) return "";
  const t = new Date(d);
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "ahora";
  if (mins < 60) return `hace ${mins} min`;
  const hm = t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (x) => new Date(x).toDateString();
  if (day(t) === day(Date.now())) return `hoy ${hm}`;
  if (day(t) === day(Date.now() - 864e5)) return `ayer ${hm}`;
  return t.toLocaleDateString([], { day: "numeric", month: "short" });
}
export const short = (s, n = 120) => (s && s.length > n ? s.slice(0, n) + "…" : s ?? "");
export const money = (n) => `$${(n ?? 0).toFixed(n >= 100 ? 0 : 2)}`;
export const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} k` : String(n ?? 0));

const STATUS = { done: "listo", failed: "falló", running: "en curso", cancelled: "cancelado", pending: "pendiente", approved: "aprobada", denied: "denegada", expired: "caducada" };

export function statusEl(s) {
  return h("span", { class: `status status-${s}`, title: s }, STATUS[s] ?? s);
}

/** "spent / limit" with a bar; no limit: just the spend. */
export function meter(spent, limit, fmt) {
  if (limit == null) return h("span", { class: "meter-plain" }, fmt(spent));
  const pct = limit > 0 ? Math.min(100, (100 * spent) / limit) : 100;
  const fill = h("div", { class: `meter-fill ${pct >= 100 ? "over" : pct >= 80 ? "near" : ""}` });
  fill.style.width = `${pct}%`;
  return h(
    "div",
    { class: "meter", title: `${fmt(spent)} de ${fmt(limit)}` },
    h("div", { class: "meter-track", "aria-hidden": "true" }, fill),
    h("span", { class: "meter-label" }, `${fmt(spent)} / ${fmt(limit)}`),
  );
}

/** A button that asks once more in place, instead of a browser dialog. */
export function confirmButton(label, action, cls = "danger") {
  let armed = false;
  let timer = null;
  const b = h(
    "button",
    {
      type: "button",
      class: cls,
      onclick: async () => {
        if (!armed) {
          armed = true;
          b.textContent = `¿Seguro? ${label}`;
          b.classList.add("armed");
          timer = setTimeout(() => {
            armed = false;
            b.classList.remove("armed");
            b.textContent = label;
          }, 4000);
          return;
        }
        clearTimeout(timer);
        await action();
      },
    },
    label,
  );
  return b;
}

/** A tool call waiting for a decision. */
export function approvalCard(a) {
  const msg = h("span", { class: "muted", "aria-live": "polite" });
  const decide = (approve) =>
    api("POST", `/approvals/${a.id}`, { approve }).then(
      () =>
        card.replaceChildren(
          h("span", { class: approve ? "ok" : "warn" }, `${approve ? "Aprobada" : "Denegada"}: ${a.toolName}`),
        ),
      (e) => {
        msg.className = "error";
        msg.textContent =
          e.data.error === "approval_not_pending"
            ? "Ya no está pendiente (decidida, caducada o el run terminó)."
            : e.message;
      },
    );
  const card = h(
    "div",
    { class: "msg approval", role: "group", "aria-label": `Aprobación para ${a.toolName}` },
    h("div", { class: "approval-head" },
      h("strong", {}, `¿Permitir ${a.toolName}?`),
      h("span", { class: "badge warn" }, "requiere decisión"),
    ),
    a.reason ? h("p", { class: "muted approval-reason" }, a.reason) : "",
    h("pre", { class: "approval-args" }, short(typeof a.args === "string" ? a.args : JSON.stringify(a.args ?? {}, null, 2), 1500)),
    h("div", { class: "row" },
      h("button", { type: "button", class: "primary", onclick: () => decide(true) }, "Aprobar"),
      h("button", { type: "button", class: "danger", onclick: () => decide(false) }, "Denegar"),
      msg,
    ),
  );
  return card;
}

export function emptyState(title, body, action) {
  return h("div", { class: "empty-state panel" },
    h("p", { class: "empty-title" }, title),
    body ? h("p", { class: "muted" }, body) : "",
    action ?? "",
  );
}
