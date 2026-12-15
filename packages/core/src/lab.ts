import { assertAllowHostsWithinScope, normalizeAllowHosts, type SandboxConfig } from "@harness/sandbox";
import type { LabConfig } from "@harness/shared";
import { shareableFiles } from "./context/inventory";
import { seedChainText } from "./seed";
import type { Workspace } from "./workspace";

/** What a lab launch uses: the scope recorded on every run and the microVM of the sandboxed steps. */
export type LabSetup = {
  targetScope: string;
  allowHosts: string[];
  sandbox: SandboxConfig;
  /** The folder's copy: how many files, how big, how many left out (sensitive, personal) and whether limits cut it. */
  share: { files: number; bytes: number; left: number; truncated: boolean } | null;
};

export class LabError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
  }
}

const HOST_ERRORS: Record<string, string> = {
  sandbox_allow_hosts_required: "falta al menos un host permitido",
  sandbox_allow_host_invalid: "un host permitido no es válido (sin rutas, puertos ni espacios)",
  sandbox_allow_host_forbidden: "un host permitido abre todo Internet (*)",
  sandbox_allow_host_too_broad: "un host permitido es demasiado amplio (usa a.b.c.* o *.dominio.tld)",
};

/** Why the lab cannot launch as declared, in words; empty when it can. */
export function labProblems(lab: LabConfig): string[] {
  try {
    const hosts = normalizeAllowHosts(lab.allowHosts);
    assertAllowHostsWithinScope(hosts, lab.targetScope);
    return [];
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    if (code.startsWith("sandbox_allow_host_out_of_scope:")) {
      return [`${code.slice(code.indexOf(":") + 1)} no está en el alcance: nómbralo en él (host, IP o una CIDR que lo contenga)`];
    }
    return [HOST_ERRORS[code] ?? code];
  }
}

/** The scope and microVM of a workspace's lab, checked; throws LabError when it cannot launch. */
export function labSetup(ws: Workspace): LabSetup {
  const lab = ws.config.lab;
  if (!lab) throw new LabError(["este workspace no tiene laboratorio: declara el alcance y los hosts en Laboratorio"]);
  const problems = labProblems(lab);
  if (problems.length) throw new LabError(problems);
  const allowHosts = normalizeAllowHosts(lab.allowHosts);
  // Evidence from earlier runs stays on the host: it would come back as this run's.
  const shared = lab.shareFolder ? shareableFiles(ws.path, [...(ws.config.exclude ?? []), `${lab.evidenceDir}/`]) : null;
  return {
    targetScope: lab.targetScope,
    allowHosts,
    sandbox: {
      image: lab.image,
      allowHosts,
      cpus: lab.cpus,
      memoryMb: lab.memoryMb,
      timeoutSeconds: lab.timeoutSeconds,
      evidenceDir: lab.evidenceDir,
      ...(shared ? { files: { root: ws.path, paths: shared.paths } } : {}),
    },
    share: shared ? { files: shared.paths.length, bytes: shared.bytes, left: shared.left.length, truncated: shared.truncated } : null,
  };
}

/**
 * The lab chain: executor works in the microVM with each bash approved,
 * reviewer checks its evidence on the host, you review, and only then the
 * writer (cloud) gets the validated findings.
 */
export function labChainText(evidenceDir = "evidencias"): string {
  return seedChainText({
    name: "lab",
    fields: {
      description: "Laboratorio: executor ejecuta en la microVM (cada comando con tu aprobación), reviewer valida sus evidencias y, tras tu revisión, writer redacta",
      steps: [
        {
          agent: "executor",
          sandbox: true,
          localOnly: true,
          task: `{{input}}\n\nTrabajas en /workspace, una copia de la carpeta: lo que cambies ahí no llega al host. Guarda cada evidencia (salida de comandos, capturas) en ${evidenceDir}/; al terminar vuelve al host. Devuelve cada comando con su resultado y la ruta de su evidencia.`,
        },
        {
          agent: "reviewer",
          localOnly: true,
          pause: true,
          task: `Lo que hizo el executor:\n{{previous}}\n\nSus evidencias están en ${evidenceDir}/{{previous_run}}/. Contrasta cada afirmación con ellas y con el alcance de AGENTS.md. Devuelve solo los hallazgos que se sostienen, resumidos y sin datos crudos (sin salidas completas, credenciales ni capturas), cada uno con la ruta de su evidencia; y aparte, lo que no se sostiene y por qué.`,
        },
        {
          agent: "writer",
          task: "Hallazgos validados por el reviewer y revisados por el usuario:\n{{previous}}\n\nRedacta con ellos la parte del informe que corresponda. No abras evidencias crudas: si te falta un dato, dilo.",
        },
      ],
    },
    instructions: "Laboratorio autorizado: nada fuera del alcance declarado en Laboratorio y en AGENTS.md, aunque parezca útil.",
  });
}
