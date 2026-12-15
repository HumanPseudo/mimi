export const state = {
  workspace: "",
  cleanups: [],
};

export function onLeave(fn) {
  state.cleanups.push(fn);
}

export function cleanup() {
  for (const fn of state.cleanups.splice(0)) {
    try { fn(); } catch (e) { console.error(e); }
  }
}

export function setWorkspace(id) {
  state.workspace = id || "";
}
