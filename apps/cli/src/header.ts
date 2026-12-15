import { basename } from "node:path";
import { keyHint, rawKeyHint, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, foregroundAnsi, rgbColor, truncateToWidth } from "@earendil-works/pi-tui";

// mimi, 16×14 pixels: the cat of apps/web/mimi.svg drawn small enough for a terminal.
const ART = `
.KK..........KK.
.KGK........KGK.
.KPGK......KGPK.
.KPPGKKKKKKGPPK.
.KPPGGGGGGGGPPK.
.KGGGGGWWGGGGGK.
KGGGGGGWWGGGGGGK
KGGEKGGWWGGEKGGK
KGDEEGWWWWGEEDGK
KGGDGWWNNWWGDGGK
KGGWWWWWWWWWWGGK
.KWWWWWKKWWWWWK.
.KLWWWWWWWWWWLK.
..KKLWWWWWWLKK..
....KKKKKKKK....
`.trim().split("\n");

const PALETTE: Record<string, [number, number, number]> = {
  K: [34, 28, 16],
  G: [93, 89, 84],
  D: [65, 61, 55],
  P: [208, 138, 138],
  W: [255, 255, 254],
  E: [140, 154, 60],
  N: [221, 124, 127],
  L: [216, 216, 216],
};

/** The cat in half blocks: each text line holds two pixel rows. */
function catLines(mode: Parameters<typeof foregroundAnsi>[1]): string[] {
  const color = (ch: string | undefined) => (ch && PALETTE[ch] ? rgbColor(...PALETTE[ch]) : null);
  const lines: string[] = [];
  for (let y = 0; y < ART.length; y += 2) {
    let line = "";
    for (let x = 0; x < ART[0].length; x++) {
      const top = color(ART[y][x]);
      const bottom = color(ART[y + 1]?.[x]);
      if (top && bottom) line += `${foregroundAnsi(top, mode)}${backgroundAnsi(bottom, mode)}▀\x1b[0m`;
      else if (top) line += `${foregroundAnsi(top, mode)}▀\x1b[0m`;
      else if (bottom) line += `${foregroundAnsi(bottom, mode)}▄\x1b[0m`;
      else line += " ";
    }
    lines.push(line);
  }
  return lines;
}

/** Replaces Pi's startup header (its logo and name) with mimi's. */
export function mimiHeader(info: { workspace: string; agent: string }): ExtensionFactory {
  return (pi) => {
    pi.on("session_start", (_event, ctx) => {
      if (!ctx.hasUI) return;
      ctx.ui.setTitle(`mimi - ${basename(ctx.cwd)}`);
      ctx.ui.setHeader((_tui, theme) => ({
        render(width: number) {
          const dot = theme.fg("muted", " · ");
          const side = [
            "",
            theme.fg("accent", theme.bold("mimi")),
            theme.fg("dim", `${info.workspace} · agente ${info.agent}`),
            "",
            [keyHint("app.interrupt", "interrumpir"), rawKeyHint("/", "comandos"), rawKeyHint("!", "bash"), keyHint("app.exit", "salir")].join(dot),
            theme.fg("dim", "Agentes, cuentas y cadenas se configuran en mimi dashboard."),
            "",
            "",
          ];
          return catLines(theme.getColorMode()).map((cat, i) => truncateToWidth(`${cat}   ${side[i] ?? ""}`, width));
        },
        invalidate() {},
      }));
    });
  };
}
