---
name: privacy-opsec-suite-fingerprint-resistance
description: "Use to reduce what re-links anonymous users: header, TLS, and client fingerprints, plus timing, size, and volume side channels."
---

# Fingerprint resistance: make users and their traffic indistinguishable

**opencode path rule:** Resolve `<plugin-root>` as `code-ops/privacy-opsec-suite/` inside your opencode config directory (the directory holding this plugin's `CONVENTIONS.md`); use it for every bundled script or reference path.

**Invoked as `/privacy-opsec-suite-fingerprint-resistance`, or by the model through the `skill` tool as `privacy-opsec-suite-fingerprint-resistance`.**

**OpenCode runtime note:** Traceless publishing, model-floor enforcement, digest rewrite, index refresh, routing guidance, compaction preservation, the lifecycle plugin, and local documentation MCP registration run automatically. The lifecycle plugin keeps a stable system prefix and writes the cost ledger. Handoff and dispatch notes ride on the next tool result or user turn. Read §A, §1, §3, §4, §6, §9, and §12 of
`<plugin-root>/CONVENTIONS.md`. Search the plugin directory for it if the path does
not resolve. It defines the operating model, the central anonymity and OpSec model (`§A`),
the interaction protocol, the safety rails, the schemas, and the lenses this skill
references by section. Leave the rest of that file unread.

- **Mode:** AUDIT.
- **Surfaces:** `identity` is what makes one user look unique. `traffic` is what an observer
  reads from the shape of encrypted traffic. The default is both. Name one to narrow the run.
- **Produces:** findings in `LEAK_REGISTER.md`, plus a summary.
- **Expectations:** state them honestly. Full protection against a global passive adversary
  is generally out of scope. The `traffic` surface reduces correlatability, it does not
  eliminate it.

## Phase 0: identify the distinguishing surface  *(checkpoint)*

Determine what could distinguish one anonymous session from another, or re-link them, on
both the client and the server side. For `traffic`, dispatch the explorer subagent to describe
what an on-path or endpoint observer can see: request and response sizes, timing, volume, and
cadence.

> **CHECKPOINT:** present the candidate fingerprint surface and the observable-traffic
> profile. Confirm the scope and the threat, meaning an on-path observer or an endpoint.

## Phase 1: enumerate and homogenize the `identity` surface

Dispatch the explorer subagent to enumerate the surface across these layers:

- **Network and transport.** The header set, its ordering, and its uniqueness, the TLS or
  JA3 fingerprint, SNI, and protocol quirks.
- **Client, when a web or application client exists.** Canvas, WebGL, and audio
  fingerprints, fonts, screen size and `devicePixelRatio`, time zone, language, plugins, and
  other browser-surface signals, plus any per-user feature flag or configuration that leaks.
- **Behavioral.** Interaction cadence, request ordering, and other patterns that correlate
  sessions.
- **Re-association.** Anything that re-links a returning anonymous user. See also the
  session audit.
- **Server.** Does the server return a distinguishing response per client that aids
  correlation?

Recommend homogenization, meaning uniform defaults that make every user look like everyone
else, rather than per-user uniqueness.

## Phase 2: find the correlatable `traffic` signatures

- **Size signatures.** Distinctive request or response sizes that reveal which action or
  which content is in play, payload-size oracles, and compression side channels of the
  CRIME and BREACH kind.
- **Timing.** Patterns that correlate an input with an output, or that let an observer link
  a user's clearnet entry to anonymized activity through end-to-end timing correlation.
- **Volume and cadence.** A request rate or a burst pattern that acts as a signature.
- **Mitigations.** Options for padding, batching, constant-rate behavior, or cover traffic,
  defaults that reduce distinguishability, and response-time normalization for a sensitive
  operation.

## Deliverables

Findings on the `§6` schema, written into `LEAK_REGISTER.md`, with leak-class
`identification` or `correlation` for `identity`, and `observability` or `correlation` for
`traffic`. A summary of both surfaces with the homogenization recommendations, the proposed
mitigations, and an honest statement of the residual risk against a global passive adversary.

## Done when

Each surface in scope is enumerated. The homogenization recommendations and the traffic
mitigations are concrete, the riskiest distinguishers are highlighted, and the limits are
stated honestly.
