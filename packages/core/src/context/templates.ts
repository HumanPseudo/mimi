import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AccountsFile } from "@harness/shared";
import { isLocalAccount, loadAccounts } from "../accounts";
import { loadAgent } from "../agents";
import type { Inventory } from "./inventory";
import { labChainText } from "../lab";

export type Template = "lab" | "dev" | "audio";

export type Answers = {
  purpose?: string;
  stack?: string;
  language?: string;
  /** Things the agent must not touch, one per line. */
  doNotTouch?: string;
};

/** A file the template would write, with why; `exists` ones are left as they are. */
export type PlannedFile = { path: string; content: string; why: string; exists: boolean };

/** The cloud model: the global default agent's. The local one: the first model of the first local account. */
export function roleModels(ws: string, accounts: AccountsFile = loadAccounts()) {
  const cloud = loadAgent("default", ws)?.model ?? null;
  const local = Object.entries(accounts).find(([, a]) => isLocalAccount(a) && !a.paused && a.models?.length);
  const first = local?.[1].models?.[0];
  return { cloud, local: local && first ? `${local[0]}/${typeof first === "string" ? first : first.id}` : null };
}

const fm = (fields: Record<string, unknown>) =>
  `---\n${Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n")}\n---\n`;

const agentFile = (fields: Record<string, unknown>, prompt: string) => `${fm(fields)}${prompt.trim()}\n`;

const BACKUP_RPP = `#!/bin/sh
# Copies every .RPP of the project to Backups/ with the date: a snapshot before risky edits.
set -e
mkdir -p Backups
stamp=$(date +%Y%m%d-%H%M%S)
for f in *.RPP *.rpp; do
  [ -e "$f" ] || continue
  cp -p "$f" "Backups/\${f%.*}-$stamp.\${f##*.}"
  echo "Backups/\${f%.*}-$stamp.\${f##*.}"
done
`;

/**
 * The files of a template for this folder (D10: who sees what is decided by role).
 * Agents that need a local model get none when there is no local account: the
 * file says so, and routing refuses rather than sending lab data to the cloud.
 */
export function planTemplate(ws: string, inv: Inventory, template: Template, answers: Answers = {}): PlannedFile[] {
  const { cloud, local } = roleModels(ws);
  const files: Array<Omit<PlannedFile, "exists">> = [];
  const add = (path: string, content: string, why: string) => files.push({ path, content, why });
  const exclude = [...inv.personal, ...inv.sensitive];
  const noLocal = "Sin cuenta local: elige un modelo local (Ollama, llama.cpp) en Agentes antes de usarlo.";

  if (template === "lab") {
    add(".mimi/config.json", JSON.stringify({ agent: "executor", ...(exclude.length ? { exclude } : {}) }, null, 2) + "\n", "agente por defecto executor; los archivos personales y sensibles, excluidos");
    add(
      ".mimi/agents/executor.md",
      agentFile(
        {
          description: "Ejecuta los pasos autorizados del laboratorio",
          model: local ?? undefined,
          localOnly: true,
          middlewares: [{ name: "approvals", tools: ["bash"] }, "trim-results"],
          receives: "Un paso del plan dentro del alcance de AGENTS.md: objetivo, hosts y comando previsto.",
          returns: "Cada comando ejecutado con su resultado (salida resumida, código de salida) y la ruta de su evidencia; lo que falló, dicho como fallo.",
          delegates: ["reviewer"],
        },
        `${local ? "" : `<!-- ${noLocal} -->\n`}Ejecutas solo pasos dentro del alcance autorizado que describe AGENTS.md. Cada comando lo aprueba el usuario. Registra cada acción como pide AGENTS.md (por ejemplo, en el manifiesto de pasos) y no inventes resultados: si un comando falla, dilo.`,
      ),
      "D10: comandos y evidencias crudas solo con un modelo local, aprobando cada bash",
    );
    add(
      ".mimi/agents/reviewer.md",
      agentFile(
        {
          description: "Revisión adversaria de hallazgos y evidencias",
          model: local ?? undefined,
          localOnly: true,
          tools: ["read", "grep", "find", "ls"],
          receives: "Hallazgos o un borrador, con las rutas de sus evidencias.",
          returns: "Una lista de problemas (afirmación, ruta de la evidencia, por qué no se sostiene o se sale del alcance), o exactamente OK.",
        },
        `${local ? "" : `<!-- ${noLocal} -->\n`}Revisas como un evaluador hostil: intenta refutar cada hallazgo con las evidencias de la carpeta, marca lo que no está respaldado y lo que se sale del alcance. No modificas archivos; devuelves una lista de problemas con su ruta.`,
      ),
      "D10: la revisión también ve evidencias crudas, así que es local",
    );
    add(
      ".mimi/agents/writer.md",
      agentFile(
        {
          description: "Redacta el informe a partir de hallazgos ya validados",
          model: cloud ?? undefined,
          tools: ["read", "edit", "write", "grep", "find", "ls"],
          receives: "Hallazgos ya validados y resumidos (nunca registros ni capturas crudas).",
          returns: "Las rutas de lo que escribió o cambió y lo que falta para cerrar la entrega.",
        },
        "Redactas la entrega a partir de los hallazgos ya validados y resumidos. No abras registros ni capturas crudas: si te falta un dato, pídelo. Respeta los encabezados y límites que indica AGENTS.md.",
      ),
      "D10: el modelo en la nube solo trabaja sobre lo validado",
    );
    add(".mimi/chains/lab.md", labChainText(), "la cadena del laboratorio: executor en la microVM → reviewer → tu revisión → writer; se lanza desde Laboratorio");
  } else if (template === "dev") {
    add(".mimi/config.json", JSON.stringify({ agent: "dev", ...(exclude.length ? { exclude } : {}) }, null, 2) + "\n", "agente por defecto dev; .env y claves excluidos");
    add(".mimi/agents/dev.md", agentFile(
        {
          description: "Desarrolla en este repo",
          model: cloud ?? undefined,
          returns: "Qué cambió (archivos), cómo se comprobó (tests ejecutados y su resultado) y lo que queda pendiente.",
          delegates: ["reviewer"],
        },
        "Sigue AGENTS.md. Antes de dar algo por hecho, ejecuta los tests que declara el proyecto."), "el agente de trabajo, con el modelo por defecto");
    add(
      ".mimi/agents/reviewer.md",
      agentFile(
        {
          description: "Revisa cambios: errores, tests que faltan, deriva de AGENTS.md",
          model: (local ?? cloud) ?? undefined,
          tools: ["read", "grep", "find", "ls", "bash"],
          receives: "Qué revisar: el diff actual o los archivos que indique quien delega.",
          returns: "Una lista de problemas (archivo:línea, qué falla, cómo arreglarlo), del más grave al menos, o exactamente OK.",
        },
        "Revisas el diff actual (git diff) contra AGENTS.md: errores, casos sin test y convenciones rotas. No modificas archivos."),
      local ? "revisión barata con el modelo local" : "revisión con el modelo por defecto (no hay cuenta local)",
    );
  } else {
    add(".mimi/config.json", JSON.stringify({ agent: "audio", ...(exclude.length ? { exclude } : {}) }, null, 2) + "\n", "agente por defecto audio");
    add(
      ".mimi/agents/audio.md",
      agentFile(
        {
          description: "Mezcla y edición en Reaper por MCP",
          model: cloud ?? undefined,
          mcp: ["reaper"],
          middlewares: [{ name: "approvals", tools: ["mcp__reaper__cut_*", "mcp__reaper__delete_*", "bash"] }, "trim-results"],
          returns: "Cada cambio como pista, FX, parámetro y valor antes → después, y el respaldo .RPP que se hizo.",
        },
        "Trabajas sobre el proyecto de Reaper con las herramientas MCP. Antes de una edición destructiva, ejecuta la skill backup-rpp. Explica cada cambio de mezcla en términos de pista, FX y parámetro.",
      ),
      "Reaper por MCP; cortar o borrar pide aprobación",
    );
    add(
      ".pi/skills/backup-rpp/SKILL.md",
      `---\nname: backup-rpp\ndescription: Copia los .RPP a Backups/ con fecha antes de una edición arriesgada\nmetadata:\n  run: scripts/backup.sh\n---\nCopia cada .RPP del proyecto a Backups/<nombre>-<fecha>.RPP. Sin modelo: \`mimi run backup-rpp\`.\n`,
      "skill sin tokens para el respaldo",
    );
    add(".pi/skills/backup-rpp/scripts/backup.sh", BACKUP_RPP, "script de la skill");
  }

  if (inv.ragSources.length && !existsSync(join(ws, ".mimi", "rag.json"))) {
    const pdfHeavy = (inv.files.byExt.pdf ?? 0) > (inv.files.byExt.md ?? 0);
    add(".mimi/rag.json", JSON.stringify({ sources: inv.ragSources, chunk: { strategy: pdfHeavy ? "page" : "markdown-headings" }, retrieve: { mode: "grep" }, inject: "context", autoIndex: true }, null, 2) + "\n", `RAG en modo grep (0 tokens) sobre ${inv.docs.length} documentos, con los pasajes de cada petición añadidos antes del run y reindexado al cambiar`);
  }

  // Case A only: the skeleton of AGENTS.md from the interview, marked as intention.
  if (inv.state === "empty") add("AGENTS.md", skeleton(inv, template, answers), "esqueleto de la entrevista; lo que no existe aún va como intención");

  return files.map((f) => ({ ...f, exists: existsSync(join(ws, f.path)) }));
}

function skeleton(inv: Inventory, template: Template, a: Answers): string {
  const kind = { lab: "laboratorio", dev: "desarrollo", audio: "producción de audio" }[template];
  const lines = [
    `# ${inv.name}`,
    "",
    a.purpose ? a.purpose : "_Propósito: pendiente._",
    "",
    "## Tipo y estado",
    "",
    `Proyecto de ${kind}, recién creado: lo que sigue es **intención**, no hay código que lo respalde todavía.${a.language ? ` Idioma de trabajo: ${a.language}.` : ""}`,
    "",
    "## Stack previsto",
    "",
    a.stack ? a.stack : "_Pendiente._",
    "",
    "## Comandos",
    "",
    "_Se completan cuando existan (mimi context check avisará)._",
    "",
    "## Qué no tocar",
    "",
    ...(a.doNotTouch ? a.doNotTouch.split("\n").filter(Boolean).map((l) => `- ${l.trim()}`) : ["_Pendiente._"]),
    "",
  ];
  return lines.join("\n");
}

/** Writes the planned files that do not exist yet. Returns the written paths. */
export function applyTemplate(ws: string, files: PlannedFile[]): string[] {
  const written: string[] = [];
  for (const f of files) {
    if (f.exists || existsSync(join(ws, f.path))) continue;
    mkdirSync(dirname(join(ws, f.path)), { recursive: true });
    writeFileSync(join(ws, f.path), f.content, { mode: f.path.endsWith(".sh") ? 0o755 : 0o644 });
    written.push(f.path);
  }
  return written;
}
