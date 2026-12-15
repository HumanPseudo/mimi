import { h } from "../lib/dom.js";
import { api, qs } from "../lib/api.js";
import { fmtDate } from "../lib/ui.js";
import { state } from "../lib/state.js";
import { PAUSE_MODES, every, pausesPanel, progressPanel } from "./chains.js";

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

/** One line of the checklist: ok or not, what it is, and what to do when it is not. */
const check = (ok, label, fix) =>
  h("li", { class: ok ? "ok" : "error" }, ok ? "✓ " : "✗ ", label, !ok && fix ? h("span", { class: "muted small" }, " · ", fix) : "");

/**
 * The authorized lab: the scope and microVM are declared once per workspace
 * (`lab` in .mimi/config.json) and the `lab` chain is launched inside them.
 */
export async function labScreen({ render }) {
  const r = await api("GET", `/lab?${qs({ workspace: state.workspace })}`);
  const lab = r.lab ?? {};
  const env = r.environment;

  const head = h("div", { class: "page-head" },
    h("div", { class: "page-head-main" },
      h("h2", {}, "Laboratorio"),
      h("p", { class: "muted" }, "Solo sistemas propios o con autorización escrita. El alcance se declara aquí una vez; cada lanzamiento lo confirmas tú."),
    ),
  );

  // What must hold before a launch, each with its fix.
  const createChain = h("button", { type: "button", class: "ghost" }, "Crear la cadena lab");
  const chainMsg = h("span", { class: "error small", "aria-live": "polite" });
  createChain.onclick = async () => {
    createChain.disabled = true;
    try {
      await api("POST", "/lab/chain", { workspace: state.workspace });
      location.reload();
    } catch (e) {
      createChain.disabled = false;
      chainMsg.textContent = ` ${e.message}`;
    }
  };
  const ready = env.matchlock && env.kvm && env.image !== false && r.lab && !r.problems.length && r.chain && !r.chain.missing.length;
  const status = h("section", { class: "section" },
    h("h3", { class: "section-title" }, "Antes de lanzar"),
    h("div", { class: "panel" },
      h("ul", { class: "stack lab-checks" },
        check(Boolean(env.matchlock), "Matchlock instalado", "instala matchlock y comprueba matchlock diagnose"),
        check(env.kvm, "KVM disponible (/dev/kvm con lectura y escritura)", "añade tu usuario al grupo kvm"),
        r.lab ? check(env.image !== false, `Imagen ${lab.image}${env.image === null ? " (no se pudo comprobar)" : ""}`, "constrúyela: matchlock build -t mi-lab-tools:latest ." ) : "",
        check(Boolean(r.lab) && !r.problems.length, r.lab ? "Alcance y hosts válidos" : "Alcance declarado", r.lab ? r.problems.join("; ") : "rellénalo abajo"),
        r.chainError
          ? check(false, "Cadena lab", r.chainError)
          : r.chain
            ? check(!r.chain.missing.length, h("span", {}, "Cadena lab: ", h("span", { class: "mono small" }, r.chain.shape), r.chain.sandboxed.length ? ` (en la microVM: ${r.chain.sandboxed.join(", ")})` : ""), `faltan agentes: ${r.chain.missing.join(", ")} (Contexto → plantilla lab, o Agentes)`)
            : h("li", { class: "error" }, "✗ Sin cadena lab · ", createChain, chainMsg),
      ),
    ),
  );

  // The scope and the microVM: the `lab` section of .mimi/config.json.
  const scope = h("textarea", { rows: 3, placeholder: "192.168.56.0/24 (laboratorio VirtualBox propio)", "aria-label": "Alcance autorizado" }, lab.targetScope ?? "");
  const hosts = h("textarea", { rows: 3, placeholder: "192.168.56.10\n192.168.56.*", "aria-label": "Hosts permitidos, uno por línea" }, (lab.allowHosts ?? []).join("\n"));
  const image = h("input", { value: lab.image ?? "mi-lab-tools:latest", "aria-label": "Imagen", size: 24 });
  const num = (v, label, min, max) => h("input", { type: "number", min, max, value: v ?? "", placeholder: "por defecto", "aria-label": label, class: "lab-num" });
  const cpus = num(lab.cpus, "CPUs", 1, 16);
  const memory = num(lab.memoryMb, "Memoria (MB)", 128, 65536);
  const timeout = num(lab.timeoutSeconds, "Duración máxima (s)", 30, 14400);
  const evidence = h("input", { value: lab.evidenceDir ?? "evidencias", "aria-label": "Carpeta de evidencias", size: 16 });
  const share = h("input", { type: "checkbox", checked: lab.shareFolder !== false });
  const saveMsg = h("span", { "aria-live": "polite" });
  const field = (label, control, hint) => h("div", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("span", { class: "field-hint muted" }, hint) : "");
  const save = async () => {
    saveMsg.className = "muted";
    saveMsg.textContent = "Guardando…";
    const n = (el) => (el.value === "" ? undefined : Number(el.value));
    const next = {
      targetScope: scope.value.trim(),
      allowHosts: hosts.value.split(/\s*[\n,]\s*/).map((x) => x.trim()).filter(Boolean),
      image: image.value.trim() || "mi-lab-tools:latest",
      cpus: n(cpus),
      memoryMb: n(memory),
      timeoutSeconds: n(timeout),
      shareFolder: share.checked,
      evidenceDir: evidence.value.trim() || "evidencias",
    };
    try {
      const f = await api("GET", `/files?${qs({ kind: "workspace-config", workspace: state.workspace })}`);
      const config = f.content ? JSON.parse(f.content) : {};
      config.lab = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
      await api("PUT", "/files", { kind: "workspace-config", workspace: state.workspace, content: JSON.stringify(config, null, 2) + "\n", hash: f.hash });
      location.reload();
    } catch (e) {
      saveMsg.className = "error";
      saveMsg.textContent = e.data?.detail ?? e.message;
    }
  };
  const form = h("section", { class: "section" },
    h("h3", { class: "section-title" }, "Alcance y microVM"),
    h("div", { class: "panel" },
      field("Alcance autorizado", scope, "Qué sistemas, de quién y con qué permiso. Cada host permitido debe aparecer aquí (host, IP o una CIDR que lo contenga)."),
      field("Hosts permitidos", hosts, "Lo único que la microVM puede alcanzar: hosts exactos, IPs o a.b.c.*. Nunca * ni rangos amplios."),
      h("div", { class: "row" },
        field("Imagen", image),
        field("CPUs", cpus),
        field("Memoria (MB)", memory),
        field("Duración máxima (s)", timeout),
      ),
      h("label", { class: "inline-label" }, share, "Copiar la carpeta a la microVM (sin lo excluido, sensible o personal; los cambios no vuelven)"),
      field("Carpeta de evidencias", evidence, "Lo que el agente deja en ella vuelve al host, en <carpeta>/<run>/; solo archivos normales, nunca enlaces."),
      r.share
        ? h("p", { class: "muted small" },
            `Se copiarán ${r.share.files} archivo(s), ${mb(r.share.bytes)}`,
            r.share.left ? `; ${r.share.left} se quedan fuera por sensibles o personales` : "",
            r.share.truncated ? "; los límites dejan fuera parte (50 MB por archivo, 200 MB en total)" : "",
            ".")
        : "",
      h("div", { class: "row" }, h("button", { type: "button", class: "primary", onclick: save }, "Guardar"), saveMsg),
    ),
  );

  // The launch: the scope it runs in, said again next to the button that confirms it.
  const input = h("textarea", { rows: 4, placeholder: "Qué hacer: el paso del plan, sus hosts y lo que debe dejar como evidencia", "aria-label": "Tarea para el laboratorio" });
  const mode = h("select", { "aria-label": "Pausas" }, PAUSE_MODES.map(([v, label]) => h("option", { value: v }, label)));
  const runMsg = h("span", { "aria-live": "polite" });
  const progress = h("div");
  const launch = h("button", { type: "button", class: "primary", disabled: !ready }, "Lanzar dentro de este alcance");
  const go = async (confirmLocalOnlyOff = false) => {
    if (!input.value.trim()) return;
    launch.disabled = true;
    runMsg.className = "muted";
    runMsg.textContent = "Arrancando la microVM…";
    try {
      const res = await api("POST", "/lab/runs", { workspace: state.workspace, input: input.value, pauses: mode.value, confirmLocalOnlyOff });
      runMsg.className = "ok";
      runMsg.textContent = "En marcha. Aprueba cada comando abajo; la revisión antes del writer aparece en Esperan tu decisión.";
      const p = progressPanel(res.rootRunId, (end) => {
        launch.disabled = false;
        runMsg.className = end.status === "done" ? "ok" : "error";
        runMsg.textContent = end.status === "done" ? `Terminada: ${end.steps} paso(s).` : `${end.status === "cancelled" ? "Cancelada" : "Falló"}${end.error ? `: ${end.error}` : ""}.`;
      });
      progress.replaceChildren(p.el);
      every(2500, p.refresh);
    } catch (e) {
      launch.disabled = false;
      runMsg.className = "error";
      if (String(e.data?.error ?? "").includes("local_only_downgrade")) {
        runMsg.replaceChildren("El último run del workspace era localOnly. ", h("button", { type: "button", class: "ghost", onclick: () => go(true) }, "Lanzar igualmente"));
      } else runMsg.textContent = Array.isArray(e.data?.detail) ? e.data.detail.join("; ") : e.message;
    }
  };
  launch.onclick = () => go();
  const pauses = pausesPanel();
  every(3000, pauses.refresh);
  const run = h("section", { class: "section" },
    h("h3", { class: "section-title" }, "Lanzar"),
    h("div", { class: "panel" },
      r.lab
        ? h("div", { class: "stack" },
            h("p", {}, h("strong", {}, "Alcance: "), lab.targetScope),
            h("p", {}, h("strong", {}, "Hosts: "), h("span", { class: "mono" }, (lab.allowHosts ?? []).join(", "))),
            r.changedSinceLastLaunch
              ? h("p", { class: "warn" }, `El alcance o los hosts cambiaron desde el último lanzamiento (${fmtDate(r.lastLaunch.at)}: ${r.lastLaunch.targetScope} · ${r.lastLaunch.allowHosts.join(", ")}). Si no lo cambiaste tú, revísalo antes de lanzar.`)
              : r.lastLaunch
                ? h("p", { class: "muted small" }, `Último lanzamiento: ${fmtDate(r.lastLaunch.at)}, con este mismo alcance.`)
                : "",
          )
        : h("p", { class: "muted" }, "Declara el alcance arriba para poder lanzar."),
      input,
      h("div", { class: "row" }, mode, launch, runMsg),
    ),
    pauses.el,
    progress,
  );

  render(head, status, run, form);
}
