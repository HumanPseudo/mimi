export class ApiError extends Error {
  constructor(status, data) {
    // Routing errors carry the skipped models: "ref: why" per line.
    const detail = Array.isArray(data?.detail)
      ? data.detail.map((d) => (d.ref ? `${d.ref}: ${d.why}` : JSON.stringify(d))).join("\n")
      : data?.detail;
    super(detail ? `${data.error}: ${detail}` : data?.error ?? `HTTP ${status}`);
    this.status = status;
    this.data = data ?? {};
  }
}

export const authHeader = () => ({ Authorization: `Bearer ${localStorage.getItem("mimi.token") ?? ""}` });

let onUnauthorized = null;
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { ...authHeader(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (onUnauthorized) onUnauthorized();
    throw new ApiError(401, data);
  }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export function qs(o) {
  return new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== "")).toString();
}

export function captureTokenFromHash() {
  const m = location.hash.match(/^#token=([^&]+)(?:&ws=(.+))?$/);
  if (!m) return false;
  localStorage.setItem("mimi.token", decodeURIComponent(m[1]));
  if (m[2]) localStorage.setItem("mimi.workspace", decodeURIComponent(m[2]));
  history.replaceState(null, "", "#/");
  return true;
}
