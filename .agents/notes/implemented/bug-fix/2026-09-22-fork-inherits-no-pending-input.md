# Agent Note: A fork starts with an empty inbox

Status: implemented

English | [中文](2026-09-22-fork-inherits-no-pending-input.zh.md)

## Problem

A user input enters the durable inbox before any turn claims it. The controller's omitted-`atSeq` default stops its boundary walk before a trailing `agent/inbox/spliced`, but an input admitted *inside* the copied prefix is still inherited: an explicit `atSeq` is the exact inclusive cut, and a turn that stops while its queued input is still pending — the Stop control cancels the active turn with `keepInbox: true` — leaves that insertion before the selected `turn/end`. [The archived turn-cut decision](../../archived/bug-fix/2026-09-11-session-controller-fork-turn-cut.md) excluded input admitted after that closing event and deliberately left this case alone.

A child forked from such a Session inherited the insertion as its own pending input. Sending the child's first prompt then answered the parent's queued message first: the child ran a turn over input its user never sent there, and the new prompt waited behind it. The same duplication applied to injected `next-step` context.

## Decision

The durable `inbox` projection folds only `agent/inbox/spliced` events at or after the Session's fork-inherited cut, which its fold state carries as `inheritedEventCount` (`InboxProjectionState` in [dsh-agent](../../../../packages/core/agent/src/types.ts), the fold in [dsh-agent-loop](../../../../packages/core/agent-loop/src/inbox.ts)). Pending input is work a driver admitted and has not claimed, so it belongs to the lifecycle that admitted it: the parent keeps delivering what it accepted, and a child built from any prefix — a user fork, a delegated fork seed, or the resume of either — starts empty.

The copied events stay byte-identical to the parent prefix, so lineage, projection-cache identity, telemetry stitching, and the `session/end-seed` boundary keep their existing meaning. Only the fold's starting point changes, and the wire value stays the two pending lists: its `viewSchema` strips the host-only cut, so clients render the child's queue from the same fold the driver claims from. The fold state's `stateVersion` rises to 2 so persisted cache rows written under the previous semantics are discarded rather than forward-applied.

## Alternatives considered

**Drop or rewrite the inherited `agent/inbox/spliced` events in the seed.** A seed must be contiguous from seq 0, so dropping events renumbers every later event and breaks `sourceEventSeqs` and delivery watermarks; rewriting payloads breaks the prefix's fidelity for lineage, projection-cache identity, and telemetry stitching.

**Extend the controller's boundary walk to skip interior inbox splices.** The insertion is not trailing, so skipping it means either cutting before the input's own turn — dropping the user message and result the caller selected — or rebuilding the prefix with renumbered events. Every other reader of a copied prefix (delegation seeds, resume) would still fold the insertion into its inbox.

**Append a clearing splice to the child at creation.** The removal records a cancellation the user never issued (`outcome: 'canceled'`), it leaves the parent's queued message visible in the child's transcript and trajectory, and `clear()` cannot distinguish the parent's pending messages from the child's own on a later resume.

**Leave the fold alone and filter in `ReactLoopInbox`.** The facade reads the projection's folded lists, and its splices address those same indices; a second filter would have to mirror index arithmetic the projection already owns, and no cold reader (queue mutation, client snapshot) would see the correction.

## Consequences

A fork no longer duplicates a parent's queued or injected input, and the project-scoped rule is uniform: the driver, the client queue, and cold readers all serve the same fold. The rule matches what `agent-team` already does when it reads a target Session's mailbox — it folds only events from `inheritedEventCount` onward. A parent's pending message never appears in a forked child, so the child's transcript differs from the copied log it still stores; readers that fold `agent/inbox/spliced` themselves from raw events (`SteeringHistory`, the client's next-step classifier) keep their own coordinates and only classify steering within the child's own suffix. Bumping `stateVersion` discards one projection cache row per Session on first read after upgrade.

## Verification

`packages/core/agent-loop/tests/inbox.spec.ts` pins the fold: a forked child with a pending parent message reads an empty inbox, its own append and remove address its own coordinates, and the parent keeps its pending message. `packages/api/session-controller/tests/session-fork.host.spec.ts` runs the production loop: input queued behind a hanging turn, `cancel(..., { keepInbox: true })`, then a fork at that turn's `turn/end` leaves the child's inbox empty and one model request carrying only the parent's earlier prompt plus the child's new prompt.
