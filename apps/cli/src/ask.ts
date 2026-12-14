import { createInterface } from "node:readline/promises";

/** Reads a line without echo. Without a terminal, reads stdin (e.g. `pass show x | mimi secret set x`). */
export async function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) return (await new Response(Bun.stdin.stream()).text()).replace(/\r?\n$/, "");
  process.stderr.write(question);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolve) => {
    let value = "";
    const onData = (data: Buffer) => {
      for (const ch of data.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          process.stdin.off("data", onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stderr.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") process.exit(130);
        value = ch === "\u007f" ? value.slice(0, -1) : value + ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

/** MIMI_PASSPHRASE (removed from the environment once read) or a hidden prompt. */
export async function askPassphrase(): Promise<string> {
  const env = process.env.MIMI_PASSPHRASE;
  delete process.env.MIMI_PASSPHRASE;
  return env ?? askHidden("Frase de paso de mimi: ");
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await rl.question(`${question} [s/N] `);
  rl.close();
  return /^(s|si|sí|y|yes)$/i.test(answer.trim());
}
