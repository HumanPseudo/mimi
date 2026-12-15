import { authHeader } from "./api.js";

/** Reads a server-sent event stream with the token in a header (EventSource cannot send one). */
export async function follow(path, onEvent, { onLeave } = {}) {
  const controller = new AbortController();
  if (onLeave) onLeave(() => controller.abort());
  try {
    const res = await fetch(path, { headers: authHeader(), signal: controller.signal });
    if (!res.ok) return;
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = chunk
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (data) onEvent(JSON.parse(data));
      }
    }
  } catch (e) {
    if (e.name !== "AbortError") console.error(e);
  }
}
