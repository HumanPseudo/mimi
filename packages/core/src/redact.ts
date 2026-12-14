// Values of every key this process has handed to Pi. Anything that carries one
// is masked before it is stored or sent back to a model.
const known = new Set<string>();
const MASK = "[secreto]";

export function addSecretValue(value: string) {
  if (value.length >= 8) known.add(value); // shorter "keys" (e.g. "local") would mask ordinary text
}

export function redactText(text: string): string {
  let out = text;
  for (const v of known) if (out.includes(v)) out = out.split(v).join(MASK);
  return out;
}

/** Masks secrets anywhere inside a JSON-compatible value. Returns the same object when nothing matched. */
export function redactDeep<T>(value: T): T {
  if (known.size === 0 || value === undefined) return value;
  const json = JSON.stringify(value);
  if (json === undefined) return value;
  let out = json;
  for (const v of known) {
    const encoded = JSON.stringify(v).slice(1, -1); // the value as it appears inside a JSON string
    if (out.includes(encoded)) out = out.split(encoded).join(MASK);
  }
  return out === json ? value : (JSON.parse(out) as T);
}
