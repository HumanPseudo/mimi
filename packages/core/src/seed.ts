import { join } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { AgentFrontmatterSchema, ChainFrontmatterSchema, type AgentFrontmatter, type ChainFrontmatter } from "@harness/shared";
import { readConfigFile, writeConfigFile, type ConfigFileRef } from "./config-files";
import { roleModels } from "./context/templates";
import { mimiHome } from "./files";

/**
 * mimi's starting agents and chains (~/.mimi/agents, ~/.mimi/chains). Each agent
 * works alone (`mimi --agent planner`) and as a step of a chain: what it gets and
 * what it hands on is in its contract (`receives`, `returns`).
 */
type SeedAgent = { name: string; model: "cloud" | "local" | "local-or-cloud"; fields: Omit<AgentFrontmatter, "model" | "fallback">; prompt: string };

export const SEED_AGENTS: SeedAgent[] = [
  {
    name: "planner",
    model: "cloud",
    fields: {
      description: "Convierte una petición en un plan y un prompt listo para quien lo ejecute; no ejecuta nada",
      tools: ["read", "grep", "find", "ls"],
      receives: "Una petición del usuario, a veces vaga o incompleta.",
      returns:
        "## Plan (pasos numerados, cada uno con su criterio de hecho), ## Supuestos y riesgos, y ## Prompt para el ejecutor: el prompt mejorado y autocontenido que otro agente puede seguir sin ver esta conversación.",
    },
    prompt: `Eres el planificador. Lees de la carpeta lo necesario para entender el contexto (AGENTS.md, README, archivos clave), pero no modificas archivos ni ejecutas comandos: tu trabajo es pensar el cómo.
Divide la petición en pasos pequeños y verificables, di qué falta saber y escribe un prompt mejorado para quien vaya a hacerlo: concreto, con rutas, restricciones y lo que debe entregar.
Si la petición es ambigua, elige la interpretación más razonable y dilo en Supuestos. Respeta el alcance y las reglas de AGENTS.md.`,
  },
  {
    name: "preparer",
    model: "cloud",
    fields: {
      description: "Convierte un plan en pasos exactos y ejecutables (comandos, archivos, valores) y lo corrige; no ejecuta",
      tools: ["read", "grep", "find", "ls"],
      receives: "Un plan (normalmente de planner) y la petición original.",
      returns:
        "## Pasos listos: cada paso con el comando o cambio exacto, dónde se ejecuta, la salida esperada y cómo deshacerlo; ## Cambios al plan: lo que corregiste o quitaste y por qué.",
    },
    prompt: `Eres el preparador. Recibes un plan y lo conviertes en instrucciones exactas para un ejecutor con menos capacidad (a menudo un modelo local): comandos completos, rutas, parámetros y valores, sin nada que interpretar.
Corrige los errores del plan, quita los pasos innecesarios o peligrosos y respeta el alcance y las reglas de AGENTS.md. No ejecutas nada.`,
  },
  {
    name: "executor",
    model: "local",
    fields: {
      description: "Ejecuta pasos ya preparados, uno a uno y con aprobación, en un modelo local",
      tools: ["bash", "read", "grep", "find", "ls", "edit", "write"],
      localOnly: true,
      middlewares: [{ name: "approvals", tools: ["bash"] }, "trim-results"],
      receives: "Pasos listos para ejecutar (normalmente de preparer), dentro del alcance.",
      returns: "Cada paso ejecutado: comando, código de salida, salida resumida y ruta de la evidencia; lo que falló o se saltó, dicho como tal.",
    },
    prompt: `Eres el ejecutor. Sigues los pasos tal como vienen, en orden, sin añadir pasos ni salirte del alcance. Cada comando lo aprueba el usuario.
Si un paso falla, te detienes, explicas el error y no improvisas. Guarda las evidencias donde diga AGENTS.md. Nunca inventes un resultado.`,
  },
  {
    name: "reviewer",
    model: "local-or-cloud",
    fields: {
      description: "Revisión adversaria: errores, afirmaciones sin respaldo y lo que se sale del alcance",
      tools: ["read", "grep", "find", "ls"],
      receives: "Un trabajo terminado (cambios, hallazgos, un borrador) y dónde están sus archivos o evidencias.",
      returns: "Una lista de problemas (dónde: archivo:línea o paso; qué falla; cómo arreglarlo), del más grave al menos, o exactamente OK.",
    },
    prompt: `Eres el revisor. Intentas refutar el trabajo que recibes contrastándolo con los archivos: el código, las evidencias, AGENTS.md. No modificas nada.
Señala solo problemas reales y con su ubicación; si todo se sostiene, responde OK.`,
  },
  {
    name: "dev",
    model: "cloud",
    fields: {
      description: "Desarrolla: cambios pequeños y verificables en el código",
      receives: "Una tarea o un plan de desarrollo.",
      returns: "Qué cambió (archivos), cómo se comprobó (tests o build ejecutados y su resultado) y lo que queda pendiente.",
    },
    prompt: `Eres desarrollador. Sigue AGENTS.md y las convenciones del repo. Haz cambios pequeños y verificables y, antes de dar algo por hecho, ejecuta los tests o el build que declara el proyecto.`,
  },
  {
    name: "devops",
    model: "cloud",
    fields: {
      description: "Infraestructura y automatización: despliegues, contenedores, CI y servidores, de forma idempotente",
      middlewares: [{ name: "approvals", tools: ["bash"] }, "trim-results"],
      receives: "Una tarea o un plan de infraestructura.",
      returns: "Qué se cambió, cómo verificarlo y cómo deshacerlo.",
    },
    prompt: `Eres DevOps. Prefieres automatización idempotente y cambios reversibles. Antes de tocar un servidor o producción, explica el impacto; cada comando lo aprueba el usuario.`,
  },
  {
    name: "writer",
    model: "cloud",
    fields: {
      description: "Redacta informes y documentos a partir de resultados ya validados",
      tools: ["read", "edit", "write", "grep", "find", "ls"],
      receives: "Resultados ya validados y resumidos (nunca registros ni evidencias crudas).",
      returns: "Las rutas de lo que escribió o cambió y lo que falta para cerrar el documento.",
    },
    prompt: `Eres redactor. Escribes a partir de resultados ya validados, con el formato y los límites que pida AGENTS.md. Si te falta un dato, lo pides; no lo inventas.`,
  },
];

export const SEED_CHAINS: Array<{ name: string; fields: ChainFrontmatter; instructions: string }> = [
  {
    name: "ciber",
    fields: {
      description: "Ciberseguridad: planner hace el plan, preparer lo deja exacto y executor lo aplica en local; revisas el plan y los pasos antes de seguir",
      steps: [{ agent: "planner", pause: true }, { agent: "preparer", pause: true }, { agent: "executor", localOnly: true }],
    },
    instructions: "Trabajo en un laboratorio autorizado: todo dentro del alcance que declara AGENTS.md. Nada fuera de él, aunque parezca útil.",
  },
  {
    name: "dev",
    fields: {
      description: "Desarrollo: planner planifica, dev implementa y reviewer revisa",
      steps: [{ agent: "planner", pause: true }, { agent: "dev" }, { agent: "reviewer" }],
    },
    instructions: "",
  },
  {
    name: "auto",
    fields: {
      description: "planner hace el plan y elige quién lo ejecuta (dev, devops, executor o writer)",
      steps: [{ agent: "planner", next: ["dev", "devops", "executor", "writer"], pause: true }],
    },
    instructions: "",
  },
];

const yaml = (fields: Record<string, unknown>) =>
  Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
    .join("\n");

/** Fields in a stable order, the same for new and updated agents. */
const ORDER = ["description", "model", "fallback", "tools", "mcp", "localOnly", "middlewares", "receives", "returns", "delegates"] as const;

export function seedAgentText(seed: SeedAgent, keep: Partial<AgentFrontmatter>, models: { cloud: string | null; local: string | null }): string {
  const model = keep.model ?? (seed.model === "cloud" ? models.cloud : seed.model === "local" ? models.local : (models.local ?? models.cloud));
  const merged: Record<string, unknown> = { ...seed.fields, model: model ?? undefined, fallback: keep.fallback, mcp: keep.mcp ?? seed.fields.mcp, middlewares: keep.middlewares ?? seed.fields.middlewares };
  const fields = AgentFrontmatterSchema.parse(Object.fromEntries(ORDER.map((k) => [k, merged[k]]).filter(([, v]) => v !== undefined)));
  const note = model ? "" : `<!-- Sin modelo ${seed.model === "local" ? "local (Ollama, llama.cpp)" : ""}: elígelo en el dashboard (Agentes) antes de usarlo. -->\n`;
  return `---\n${yaml(fields)}\n---\n${note}${seed.prompt.trim()}\n`;
}

export function seedChainText(c: (typeof SEED_CHAINS)[number]): string {
  const fields = ChainFrontmatterSchema.parse(c.fields);
  // Steps as YAML lists of flow maps: readable and editable by hand.
  const steps = fields.steps.map((s) => `  - ${JSON.stringify(s).replace(/"([a-zA-Z]+)":/g, "$1: ")}`).join("\n");
  return `---\n${yaml({ description: fields.description })}\nsteps:\n${steps}\n---\n${c.instructions ? `${c.instructions}\n` : ""}`;
}

export type SeedFile = { kind: "agent" | "chain"; name: string; action: "create" | "update" | "same" | "keep"; content: string; why: string };

/**
 * What `mimi agents seed` would write. New files are created; an existing one is
 * kept unless `update`, which rewrites prompt, tools and contract but keeps the
 * agent's model, fallback, MCP servers and middlewares (the old file goes to .history).
 */
export function planSeed(opts: { update?: boolean; workspace?: string } = {}): SeedFile[] {
  const models = roleModels(opts.workspace ?? mimiHome());
  const out: SeedFile[] = [];
  for (const seed of SEED_AGENTS) {
    const current = readConfigFile({ kind: "agent", scope: "global", name: seed.name });
    let keep: Partial<AgentFrontmatter> = {};
    if (current.exists) {
      const parsed = AgentFrontmatterSchema.safeParse(parseFrontmatter(current.content).frontmatter);
      if (parsed.success) keep = parsed.data;
    }
    const content = seedAgentText(seed, keep, models);
    const action = !current.exists ? "create" : !opts.update ? "keep" : current.content === content ? "same" : "update";
    out.push({ kind: "agent", name: seed.name, action, content, why: seed.fields.description ?? "" });
  }
  for (const chain of SEED_CHAINS) {
    const current = readConfigFile({ kind: "chain", scope: "global", name: chain.name });
    const content = seedChainText(chain);
    const action = !current.exists ? "create" : !opts.update ? "keep" : current.content === content ? "same" : "update";
    out.push({ kind: "chain", name: chain.name, action, content, why: chain.fields.description ?? "" });
  }
  return out;
}

/** Writes the planned creates and updates; an update keeps the previous file in ~/.mimi/.history. */
export async function applySeed(files: SeedFile[]): Promise<string[]> {
  const written: string[] = [];
  for (const f of files) {
    if (f.action !== "create" && f.action !== "update") continue;
    const ref: ConfigFileRef = { kind: f.kind, scope: "global", name: f.name };
    await writeConfigFile(ref, f.content, readConfigFile(ref).hash);
    written.push(join(f.kind === "agent" ? "agents" : "chains", `${f.name}.md`));
  }
  return written;
}
