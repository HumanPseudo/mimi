import { mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { AgentAnswer } from "../delegate";
import { errorText } from "../outcome";
import { Type } from "typebox";
import { checkContext } from "./check";
import { buildInventory, isExcluded, type Inventory } from "./inventory";
import { readContextProposal, saveContextProposal, approveContextProposal } from "./proposal";
import { planTemplate, type Answers, type Template } from "./templates";

/** Files the agent may open while drafting a context: enough to understand, not the whole repo. */
export const INIT_MAX_READS = 15;
const TEMPLATES: Template[] = ["lab", "dev", "audio"];
const TEMPLATE_LABEL: Record<Template, string> = { lab: "laboratorio", dev: "desarrollo", audio: "audio" };

/** The `context-reviewer` agent: `ask` runs it as a child run and returns its final answer. */
export type Reviewer = { label: string; ask(prompt: string, signal?: AbortSignal): Promise<AgentAnswer> };

/** The task given to the reviewer: the draft and the lines it cites, nothing else. */
export function reviewPrompt(text: string, excerpts: string): string {
  return [
    "Revisa, como revisor escéptico, un documento de contexto (AGENTS.md) propuesto para este proyecto.",
    "Compara cada afirmación con los fragmentos citados de sus archivos. Si un fragmento no basta, puedes abrir el archivo citado; no modifiques nada.",
    "",
    "Documento propuesto:",
    "",
    text,
    "",
    "Fragmentos citados:",
    "",
    excerpts || "(ninguno)",
    "",
    "Tu respuesta final: solo las afirmaciones falsas o no respaldadas, una por línea, con su cita y por qué. Si todo está respaldado, responde exactamente: OK",
  ].join("\n");
}

/** Small, model-friendly view of the inventory: the prompt carries this, never the files. */
export function inventoryBrief(inv: Inventory) {
  const top = Object.entries(inv.files.byExt).sort((a, b) => b[1] - a[1]).slice(0, 12);
  return {
    name: inv.name,
    state: inv.state,
    template: inv.kind,
    origin: inv.origin,
    git: inv.git.repo ? { branch: inv.git.branch, commits: inv.git.commits, lastCommit: inv.git.lastCommit, remotes: inv.git.remotes } : null,
    files: { total: inv.files.total, byExt: Object.fromEntries(top), topDirs: inv.files.topDirs.slice(0, 30) },
    manifests: inv.manifests,
    contextHere: inv.loaded,
    otherAiFiles: inv.context.map((c) => c.path).filter((p) => p !== inv.loaded),
    inheritedContext: inv.inherited,
    docs: inv.docs.slice(0, 25),
    audio: inv.audio,
    nameMeta: inv.nameMeta,
    doNotOpen: [...inv.sensitive, ...inv.personal, ...inv.excluded],
  };
}

export function draftPrompt(inv: Inventory, template: Template | null): string {
  const append = inv.state === "context";
  return [
    `Prepara el contexto de IA de esta carpeta (protocolo /init de mimi, caso ${append ? "C: ya tiene contexto" : "B: código sin contexto"}).`,
    "",
    "Inventario hecho sin modelo (no lo repitas a mano; úsalo):",
    "```json",
    JSON.stringify(inventoryBrief(inv), null, 1),
    "```",
    "",
    "Reglas:",
    `- Lee solo lo necesario para entender el proyecto: README, manifiestos, puntos de entrada y algunos módulos centrales. Como mucho ${INIT_MAX_READS} lecturas.`,
    "- No abras nada de `doNotOpen`: son claves, archivos sensibles o personales. Puedes nombrarlos en \"Qué no tocar\".",
    "- Cada afirmación sobre el proyecto lleva su cita en backticks: `ruta:línea` o `ruta:inicio-fin`.",
    "- Lo que no se puede deducir de los archivos va en una sección \"## Preguntas abiertas\". No inventes.",
    inv.inherited.length ? `- Ya hay contexto en carpetas superiores (${inv.inherited.join(", ")}): no repitas lo que dice. Si algo de esta carpeta parece común a sus proyectos hermanos, ponlo en \"## Para la carpeta superior\".` : "",
    inv.audio.length ? "- El audio no se escucha ni se abre: usa el resumen del .RPP del inventario (tempo, pistas, FX)." : "",
    inv.origin === "third-party" ? "- El repo parece de terceros (ningún commit es del usuario): describe para qué lo tiene el usuario si se deduce, y no lo presentes como proyecto suyo." : "",
    template ? `- Plantilla elegida: ${TEMPLATE_LABEL[template]}.` : "",
    "- Escribe en el idioma de la documentación que ya existe en la carpeta.",
    append
      ? `- Ya existe ${inv.loaded}: NO lo reescribas. Léelo y propón solo lo que falte o esté desactualizado, como secciones nuevas (## …) que se añadirán al final.`
      : "- Secciones: ## Propósito, ## Estructura, ## Comandos, ## Convenciones, ## Qué no tocar, ## Preguntas abiertas.",
    "- Si quieres comprobar que un comando de test o build funciona, ejecútalo con bash (el usuario lo aprueba) y anota el resultado.",
    "- Termina llamando a la herramienta propose_context con el texto completo. Si devuelve problemas, corrígelos y vuelve a llamarla.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** `path:a-b` citations of a text, with those lines from the files: what a reviewer needs to judge it. */
export function citedExcerpts(ws: string, text: string, hidden: string[], maxChars = 14_000): string {
  const out: string[] = [];
  let size = 0;
  for (const m of new Set([...text.matchAll(/`([^`\s]+):(\d+)(?:-(\d+))?`/g)].map((x) => x[0]))) {
    const [, rel, a, b] = m.match(/`([^`\s]+):(\d+)(?:-(\d+))?`/)!;
    const path = resolve(ws, rel);
    if (isExcluded(rel, hidden) || !existsSync(path) || !statSync(path).isFile()) continue;
    const lines = readFileSync(path, "utf8").split("\n");
    const from = Math.max(1, Number(a) - 2);
    const to = Math.min(lines.length, Number(b ?? a) + 2);
    const chunk = `--- ${rel}:${from}-${to}\n${lines.slice(from - 1, to).join("\n")}`;
    if (size + chunk.length > maxChars) break;
    out.push(chunk);
    size += chunk.length;
  }
  return out.join("\n");
}

/**
 * Context protocol inside a session (plan: "Contexto de una carpeta"):
 * - `/init [lab|dev|audio]`: inventory (no model), template, then the agent drafts.
 * - `propose_context`: procedural check, one review by another model, proposal.
 * - A guard: excluded paths (config `exclude`) are never opened by file tools,
 *   and while drafting, sensitive files neither; the number of reads is capped.
 */
export function contextExtension(opts: { exclude: string[]; review: () => Reviewer | null }): ExtensionFactory {
  return (pi) => {
    let drafting: { inv: Inventory; template: Template | null; reads: number; reviewed: boolean } | null = null;
    let drafted: (() => void) | null = null;
    pi.on("agent_settled", () => {
      drafted?.();
      drafted = null;
    });

    pi.on("tool_call", async (event, ctx) => {
      const input = (event.input ?? {}) as Record<string, unknown>;
      const hidden = drafting ? [...drafting.inv.sensitive, ...drafting.inv.personal] : [];
      const touches = (p: unknown) => {
        if (typeof p !== "string" || !p) return false;
        const rel = relative(ctx.cwd, resolve(ctx.cwd, p)).split("\\").join("/");
        return isExcluded(rel, [...opts.exclude, ...hidden]);
      };
      const paths = [input.path, input.file_path, input.filePath, input.pattern && input.path];
      if (paths.some(touches)) return { block: true, reason: "Ruta excluida en .mimi/config.json (exclude) o sensible: mimi no la abre." };
      if (event.toolName === "bash" && typeof input.command === "string") {
        const words = String(input.command).split(/[\s'"=<>|;&()]+/).filter(Boolean);
        if (words.some(touches)) return { block: true, reason: "El comando toca una ruta excluida o sensible: mimi no lo ejecuta." };
      }
      if (drafting && event.toolName === "read" && ++drafting.reads > INIT_MAX_READS) {
        return { block: true, reason: `Tope de ${INIT_MAX_READS} lecturas para preparar el contexto: escribe con lo que tienes y llama a propose_context.` };
      }
    });

    pi.registerCommand("init", {
      description: "Prepara el contexto de IA de esta carpeta (inventario sin tokens, borrador, verificación)",
      handler: async (args, ctx) => {
        const ws = ctx.cwd;
        const inv = buildInventory(ws);
        mkdirSync(join(ws, ".mimi", "cache"), { recursive: true });
        writeFileSync(join(ws, ".mimi", "cache", "inventory.json"), JSON.stringify(inv, null, 2) + "\n");
        const say = (m: string, level: "info" | "warning" | "error" = "info") => (ctx.hasUI ? ctx.ui.notify(m, level) : console.error(`mimi: ${m}`));

        const asked = args?.trim().split(/\s+/)[0] as Template | undefined;
        let template: Template | null = asked && TEMPLATES.includes(asked) ? asked : inv.kind.template;
        say(
          `Inventario: ${inv.files.total} archivos, ${inv.state === "empty" ? "carpeta vacía" : inv.state === "context" ? `contexto en ${inv.loaded}` : "sin contexto de IA"}; ` +
            `plantilla sugerida: ${inv.kind.template ? TEMPLATE_LABEL[inv.kind.template] : "ninguna"} (${inv.kind.why})` +
            (inv.sensitive.length + inv.personal.length ? `; ${inv.sensitive.length + inv.personal.length} rutas sensibles o personales que no se abrirán` : ""),
        );
        if (ctx.hasUI && !asked) {
          const options = [...(template ? [template] : []), ...TEMPLATES.filter((t) => t !== template)].map((t) => TEMPLATE_LABEL[t]).concat("ninguna");
          const pick = await ctx.ui.select("Plantilla para esta carpeta", options);
          if (pick === undefined) return;
          template = (TEMPLATES.find((t) => TEMPLATE_LABEL[t] === pick) ?? null) as Template | null;
        }
        if (inv.origin === "third-party") say("Parece un repo de terceros (ningún commit es tuyo): solo se propondrá una nota breve.", "warning");

        // Case A: an interview, no model. Answers become the AGENTS.md skeleton.
        let answers: Answers = {};
        if (inv.state === "empty" && ctx.hasUI) {
          answers = {
            purpose: (await ctx.ui.input("Propósito del proyecto, en una frase")) || undefined,
            stack: (await ctx.ui.input("Stack o herramientas previstas", "p. ej. TypeScript + Bun, Reaper, Kali")) || undefined,
            language: (await ctx.ui.input("Idioma de trabajo", "español")) || undefined,
            doNotTouch: (await ctx.ui.input("Qué no debe tocar el agente (separa con ;)"))?.split(";").join("\n") || undefined,
          };
        }
        const planned = template ? planTemplate(ws, inv, template, answers) : [];
        const target = inv.loaded ?? "AGENTS.md";
        const skeleton = planned.find((f) => f.path === "AGENTS.md" && !f.exists);
        saveContextProposal(ws, {
          target,
          mode: inv.state === "context" ? "append" : "create",
          template: planned.filter((f) => f.path !== "AGENTS.md"),
          text: skeleton?.content ?? null,
          check: null,
          review: null,
        });
        const fresh = planned.filter((f) => !f.exists && f.path !== "AGENTS.md");
        if (fresh.length) say(`Plantilla ${template ? TEMPLATE_LABEL[template] : ""}: propone ${fresh.map((f) => f.path).join(", ")}.`);

        if (inv.state === "empty") {
          if (ctx.hasUI && (await ctx.ui.confirm("¿Guardar el esqueleto y la plantilla?", `${target} con lo que respondiste (marcado como intención) y ${fresh.length} archivos de plantilla.`))) {
            say(`Guardado: ${approveContextProposal(ws).join(", ")}`);
          } else say("Propuesta en .mimi/context-proposal/. Apruébala con: mimi context approve");
          return;
        }
        // Cases B and C: the agent drafts with the inventory, within a read budget.
        drafting = { inv, template, reads: 0, reviewed: false };
        // Without a UI (-p, API) the run would end with the command: wait for the draft.
        const done = ctx.hasUI ? null : new Promise<void>((r) => (drafted = r));
        pi.sendUserMessage(draftPrompt(inv, template));
        await done;
      },
    });

    pi.registerTool({
      name: "propose_context",
      label: "Propose context",
      description:
        "Propose the AI context of this folder (the text of AGENTS.md, or new sections for the existing context file). " +
        "mimi checks it (cited paths and lines exist, commands are declared, no secrets), gets it reviewed once by another model, and the user approves it. Use it at the end of /init.",
      parameters: Type.Object({ text: Type.String({ description: "Full markdown text, with `path:line` citations" }) }),
      async execute(_id, params, signal, _onUpdate, ctx) {
        const reply = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...(isError ? { isError } : {}) });
        const ws = ctx.cwd;
        const inv = drafting?.inv ?? buildInventory(ws);
        const check = checkContext(ws, params.text, inv);
        if (!check.ok) return reply(`La verificación encontró problemas. Corrígelos y vuelve a llamar a propose_context:\n- ${check.problems.join("\n- ")}`, true);

        // One review by another agent (its own run and routing), on the draft and the lines it cites.
        let review: string | null = null;
        const reviewer = opts.review();
        if (drafting && !drafting.reviewed) {
          if (!reviewer) {
            review = "(sin revisión: no hay agente para el rol context-reviewer; defínelo en roles de .mimi/config.json o crea el agente context-reviewer)";
            if (ctx.hasUI) ctx.ui.notify(`mimi: ${review}`, "warning");
          } else {
            drafting.reviewed = true;
            const excerpts = citedExcerpts(ws, params.text, [...inv.sensitive, ...inv.personal]);
            try {
              const answer = await reviewer.ask(reviewPrompt(params.text, excerpts), signal);
              review = answer.status === "done" ? answer.output.trim() || null : `(no se pudo revisar con ${reviewer.label}: ${answer.error ?? answer.status}; run ${answer.runId})`;
            } catch (error) {
              review = `(no se pudo revisar con ${reviewer.label}: ${errorText(error)})`;
            }
            if (review?.startsWith("(no se pudo")) {
              // A review that failed is not a review: say so instead of passing the draft as reviewed.
              drafting.reviewed = false;
              if (ctx.hasUI) ctx.ui.notify(`mimi: ${review}`, "warning");
            } else if (review && review !== "OK") {
              saveContextProposal(ws, { target: inv.loaded ?? "AGENTS.md", mode: inv.state === "context" ? "append" : "create", text: params.text, check, review });
              return reply(`Revisión de ${reviewer.label}:\n${review}\n\nCorrige lo que sea cierto (comprueba en los archivos) y vuelve a llamar a propose_context con el texto final.`, true);
            }
          }
        }

        const p = saveContextProposal(ws, { target: inv.loaded ?? "AGENTS.md", mode: inv.state === "context" ? "append" : "create", text: params.text, check, review: review ?? readContextProposal(ws)?.review ?? null });
        drafting = null;
        const reviewed = p.review && !p.review.startsWith("(") ? `; revisado por ${reviewer?.label ?? "otro agente"}` : `; ${p.review ?? "sin revisión"}`;
        const summary = `${check.citations} citas verificadas${check.notes.length ? `; avisos: ${check.notes.slice(0, 5).join("; ")}` : ""}${reviewed}`;
        const what = p.mode === "append" ? `añadir secciones al final de ${p.target}` : `crear ${p.target}`;
        if (ctx.hasUI && (await ctx.ui.confirm(`¿Aprobar el contexto propuesto?`, `Se va a ${what}${p.template.some((f) => !f.exists) ? ` y escribir ${p.template.filter((f) => !f.exists).length} archivos de plantilla` : ""}.\n${summary}\nTexto en .mimi/context-proposal/context.md`))) {
          return reply(`Aprobado: ${approveContextProposal(ws).join(", ")}. ${summary}`);
        }
        return reply(`Propuesta guardada en .mimi/context-proposal/ (${summary}). El usuario la aprueba con: mimi context approve, o en el dashboard.`);
      },
    });
  };
}
