# ADR 001: Do not integrate HexStrike

- Status: Accepted
- Date: 2026-12-13
- Deciders: Mimi maintainer

## Context

HexStrike is an external AI-driven offensive security framework that exposes a
large tool server and agent behavior over HTTP. It is attractive as a shortcut:
many recon and exploitation tools are pre-wired, and an agent can call them
without the harness owning each integration.

Mimi already has the pieces needed for authorized lab work: Pi sessions, a
role/agent model, SQLite evidence tables, per-scope model routing, and a
Matchlock microVM with an explicit network allow-list. Adding HexStrike would
introduce a second execution control plane, a second tool inventory, and a
second place where scope and authorization could be lost.

## Decision

Mimi will not embed, proxy, or depend on HexStrike. Tool execution happens
through the Pi `bash` tool inside a Matchlock microVM, using a local Kali image.
Scope is enforced by Mimi before the VM starts and by Matchlock at the network
layer.

The harness will also not add:

- a web terminal or SSH console;
- Grafana or generic system-monitoring panels;
- Hack The Box or other external target integrations;
- browser or agent flows designed to bypass provider guardrails;
- relay VPS infrastructure for testing third-party systems.

## Consequences

Positive:

- One execution boundary and one audit trail (`runs`, `messages`,
  `tool_calls`, `run_state`).
- The allow-list is visible on every run and cannot be widened by a tool call.
- The lab image is reproducible from the repository `Dockerfile`.
- Local execution does not require sending commands or results to a third-party
  tool service.

Negative:

- Mimi must maintain the lab image and any future first-party tool adapters.
- Some HexStrike convenience features (prebuilt exploit modules, dashboards) are
  not available and must be run manually inside the VM when authorized.
- Reviewers need to read the run chain instead of a third-party UI.

## Follow-up

- Keep `docs/pentest-lab.md` aligned with the adapter's validation rules.
- Revisit only if a first-party tool integration can preserve the same single
  scope boundary and evidence trail.
