import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { money, tokens, meter, confirmButton, emptyState } from "../lib/ui.js";
import { vaultBox, modelPicker, accountForm } from "../lib/components.js";
import { fileEditor } from "../lib/editor.js";
import { state, onLeave } from "../lib/state.js";

function spendCell(a) {
  if (!a) return h("span", { class: "muted" }, "—");
  const s = a.spend;
  return h(
    "div",
    { class: "spend-cell" },
    meter(s.costUsd, a.limits?.monthlyUsd, money),
    a.limits?.monthlyTokens != null
      ? meter(s.tokens, a.limits.monthlyTokens, tokens)
      : h("div", { class: "muted small" }, `${tokens(s.tokens)} tokens · ${s.requests} respuestas${s.errors ? ` · ${s.errors} errores` : ""}`),
  );
}

export async function startScreen({ render, route }) {
  const [vault, accounts, agents] = await Promise.all([
    api("GET", "/secrets"),
    api("GET", "/accounts"),
    state.workspace ? api("GET", `/agents?${qs({ workspace: state.workspace })}`) : { agents: [] },
  ]);
  const def = agents.agents.find((a) => a.name === "default");

  const step = (n, title, done, body, hint) =>
    h("section", { class: `panel step ${done ? "is-done" : ""}` },
      h("div", { class: "step-head" },
        h("div", { class: "step-index", "aria-hidden": "true" }, String(n)),
        h("div", { class: "step-heading" },
          h("h3", { class: "step-title" }, title),
          hint ? h("p", { class: "muted" }, hint) : "",
        ),
        h("span", { class: `badge ${done ? "ok" : ""}` }, done ? "Listo" : "Pendiente"),
      ),
      h("div", { class: "step-body" }, body),
    );

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Configuración inicial"),
        h("h2", {}, "Empezar"),
        h("p", { class: "muted lead" }, "Configura lo esencial una vez. Luego abre ", h("code", {}, "mimi"), " en cualquier carpeta y trabaja desde el chat."),
      ),
    ),
    h("div", { class: "steps" },
      step(1, "Frase de paso", vault.unlocked, vaultBox(vault, route), "Protege las keys locales de tus cuentas."),
      step(
        2,
        "Cuentas",
        accounts.accounts.length > 0,
        h("div", {},
          accounts.accounts.length
            ? h("ul", { class: "plain-list account-list" },
                accounts.accounts.map((a) =>
                  h("li", { class: "account-list-item" },
                    h("div", { class: "account-list-main" },
                      h("strong", {}, a.name),
                      h("span", { class: "muted" }, a.provider),
                    ),
                    a.paused
                      ? h("span", { class: "badge warn" }, "en pausa")
                      : a.problem
                        ? h("span", { class: "badge bad" }, a.problem)
                        : h("span", { class: "badge ok" }, "lista"),
                  ),
                ),
              )
            : h("p", { class: "muted" }, "Aún no hay cuentas configuradas."),
          h("div", { class: "subsection" }, h("h4", { class: "subsection-title" }, "Añadir cuenta"), await accountForm(route)),
        ),
        "Conecta un proveedor o un endpoint compatible con OpenAI.",
      ),
      step(
        3,
        "Modelo del agente por defecto",
        Boolean(def?.model),
        await modelPicker({ name: "default", scope: def?.scope ?? "global", current: def, onSaved: () => setTimeout(route, 600), workspace: () => state.workspace }),
        "Elige qué modelo usará el agente por defecto.",
      ),
    ),
    def?.model
      ? h("div", { class: "panel success-panel" },
          h("p", { class: "ok strong" }, "Todo listo."),
          h("p", { class: "muted" }, "Escribe en el ", h("a", { href: "#/chat" }, "chat"), " o abre ", h("code", {}, "mimi"), " en una carpeta."),
          h("div", { class: "row" }, h("a", { class: "btn-link primary", href: "#/chat" }, "Ir al chat")),
        )
      : "",
  );
}

export async function accountsScreen({ render }) {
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
        r.accounts.length
          ? h("div", { class: "panel table-wrap" },
              h("table", { class: "data-table" },
                h("thead", {}, h("tr", {}, ...["Cuenta", "Proveedor", "Credencial", "Endpoint", "Estado", "Este mes", ""].map((t) => h("th", { scope: "col" }, t)))),
                h("tbody", {}, r.accounts.map((a) =>
                  h("tr", {},
                    h("td", {}, h("strong", {}, a.name)),
                    h("td", {}, a.provider),
                    h("td", { class: "mono" }, a.auth),
                    h("td", { class: "mono" }, a.baseUrl ?? "catálogo de Pi", a.local ? h("span", { class: "badge" }, "local") : ""),
                    h("td", {}, a.paused ? h("span", { class: "badge warn" }, "en pausa") : a.problem ? h("span", { class: "badge bad" }, a.problem) : h("span", { class: "badge ok" }, "lista")),
                    h("td", {}, spendCell(spend[a.name])),
                    h("td", {}, h("button", { type: "button", class: "ghost", onclick: () => toggle(a) }, a.paused ? "Reanudar" : "Pausar")),
                  ),
                )),
              ),
            )
          : emptyState("No hay cuentas", "Añade una cuenta para empezar a usar modelos."),
      );
    } catch (e) {
      table.replaceChildren(h("p", { class: "error" }, e.message));
    }
  };
  const editor = fileEditor({ kind: "accounts" }, { template: "{\n}\n", onSaved: loadTable, onLeave });
  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Configuración"),
        h("h2", {}, "Cuentas"),
        h("p", { class: "muted" }, "Gestiona proveedores, credenciales y estado de cada cuenta."),
      ),
    ),
    h("section", { class: "section" }, h("h3", { class: "section-title" }, "Cuentas configuradas"), table),
    h("section", { class: "section panel" }, h("h3", { class: "section-title" }, "Añadir cuenta"), await accountForm(() => { editor.load(); loadTable(); })),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Archivo de cuentas"),
      h("p", { class: "muted" }, h("code", {}, "~/.mimi/accounts.json"), " · Sin secretos: ", h("code", {}, '"auth"'), " es ", h("code", {}, "secret:<nombre>"), ", ", h("code", {}, "env:<VARIABLE>"), ", ", h("code", {}, "pi-login"), " o ", h("code", {}, "none"), "."),
      editor.el,
    ),
  );
  loadTable();
}

export async function secretsScreen({ render, route }) {
  const r = await api("GET", "/secrets");
  if (!r.initialized) {
    render(
      h("div", { class: "page-head" },
        h("div", { class: "page-head-main" },
          h("p", { class: "eyebrow" }, "Seguridad"),
          h("h2", {}, "Secretos"),
          h("p", { class: "muted" }, "Crea la frase de paso para guardar secretos cifrados localmente."),
        ),
      ),
      h("div", { class: "panel" }, vaultBox(r, route)),
    );
    return;
  }
  const name = h("input", { placeholder: "nombre", "aria-label": "Nombre del secreto" });
  const value = h("input", { type: "password", placeholder: "valor", autocomplete: "off", size: 40, "aria-label": "Valor del secreto" });
  const msg = h("span", { "aria-live": "polite" });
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
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Seguridad"),
        h("h2", {}, "Secretos"),
        h("p", { class: "muted" }, "Cifrados con age post-cuántico en ", h("code", {}, "~/.mimi/secrets/"), ". Se pueden escribir, rotar y quitar; nunca leer."),
      ),
    ),
    h("div", { class: "panel" }, vaultBox(r, route)),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Secretos guardados"),
      r.names.length
        ? h("div", { class: "panel table-wrap" },
            h("table", { class: "data-table" },
              h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Nombre"), h("th", { scope: "col" }, "Acciones"))),
              h("tbody", {}, r.names.map((n) =>
                h("tr", {},
                  h("td", { class: "mono" }, n),
                  h("td", {}, h("div", { class: "row" },
                    h("button", { type: "button", class: "ghost", onclick: () => { name.value = n; value.focus(); } }, "Rotar"),
                    confirmButton("Quitar", () => api("DELETE", `/secrets/${n}`).then(route)),
                  )),
                ),
              )),
            ),
          )
        : emptyState("No hay secretos guardados", "Añade uno abajo cuando lo necesites."),
    ),
    h("section", { class: "section panel" },
      h("h3", { class: "section-title" }, "Escribir o rotar"),
      h("div", { class: "row form-row" }, name, value, h("button", { type: "button", class: "primary", onclick: save }, "Guardar"), msg),
    ),
  );
}

export async function usageScreen({ ym, render }) {
  const now = new Date();
  ym ??= `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const r = await api("GET", `/usage?${qs({ month: ym })}`);
  const monthInput = h("input", { type: "month", value: ym, "aria-label": "Mes", onchange: () => (location.hash = `#/usage/${monthInput.value}`) });
  const total = r.accounts.reduce((t, a) => ({ cost: t.cost + a.spend.costUsd, tokens: t.tokens + a.spend.tokens }), { cost: 0, tokens: 0 });

  const budgetRow = (w) => {
    const usd = h("input", { type: "number", min: "0", step: "0.01", placeholder: "USD", value: w.budget?.monthlyUsd ?? "", class: "num", "aria-label": `Presupuesto USD para ${w.name}` });
    const tok = h("input", { type: "number", min: "0", step: "1000", placeholder: "tokens", value: w.budget?.monthlyTokens ?? "", class: "num", "aria-label": `Presupuesto tokens para ${w.name}` });
    const msg = h("span", { "aria-live": "polite" });
    const save = () =>
      api("PUT", `/workspaces/${w.id}/budget`, { monthlyUsd: usd.value, monthlyTokens: tok.value }).then(
        () => { msg.className = "ok"; msg.textContent = "Guardado."; setTimeout(() => (msg.textContent = ""), 1500); },
        (e) => { msg.className = "error"; msg.textContent = e.message; },
      );
    return h("tr", {},
      h("td", { title: w.path }, h("strong", {}, w.name), h("div", { class: "muted small mono" }, w.path)),
      h("td", {}, meter(w.spend.costUsd, w.budget?.monthlyUsd, money)),
      h("td", {}, meter(w.spend.tokens, w.budget?.monthlyTokens, tokens)),
      h("td", {}, h("div", { class: "row" }, usd, tok, h("button", { type: "button", class: "ghost", onclick: save }, "Guardar"), msg)),
    );
  };

  render(
    h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("p", { class: "eyebrow" }, "Control"),
        h("h2", {}, "Gasto"),
        h("p", { class: "muted" }, "Seguimiento de coste y tokens por cuenta y por workspace."),
      ),
      h("div", { class: "row page-actions" }, monthInput, h("span", { class: "badge" }, `Total: ${money(total.cost)} · ${tokens(total.tokens)} tokens`)),
    ),
    h("p", { class: "muted" }, "El coste sale del catálogo de Pi o del campo cost de los modelos de la cuenta; las cuentas gratuitas o de suscripción pueden mostrar $0 o un coste equivalente. Superar un límite de cuenta pasa al siguiente modelo de la cadena; agotar el presupuesto de un workspace detiene sus runs."),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Por cuenta"),
      h("div", { class: "panel table-wrap" },
        h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, ...["Cuenta", "Coste", "Tokens", "Respuestas"].map((t) => h("th", { scope: "col" }, t)))),
          h("tbody", {}, r.accounts.map((a) =>
            h("tr", {},
              h("td", {}, h("strong", {}, a.name), " ", a.paused ? h("span", { class: "badge warn" }, "en pausa") : "", a.known ? "" : h("span", { class: "badge" }, "ya no existe")),
              h("td", {}, meter(a.spend.costUsd, a.limits?.monthlyUsd, money)),
              h("td", {}, meter(a.spend.tokens, a.limits?.monthlyTokens, tokens)),
              h("td", {}, `${a.spend.requests}${a.spend.errors ? ` (${a.spend.errors} errores)` : ""}`),
            ),
          )),
        ),
      ),
      h("p", { class: "muted small" }, "Los límites de cuenta (limits.monthlyUsd, limits.monthlyTokens) se editan en Cuentas."),
    ),
    h("section", { class: "section" },
      h("h3", { class: "section-title" }, "Por workspace"),
      h("div", { class: "panel table-wrap" },
        h("table", { class: "data-table" },
          h("thead", {}, h("tr", {}, ...["Workspace", "Coste", "Tokens", "Presupuesto mensual (vacío: sin límite)"].map((t) => h("th", { scope: "col" }, t)))),
          h("tbody", {}, r.workspaces.map(budgetRow)),
        ),
      ),
    ),
  );
}
