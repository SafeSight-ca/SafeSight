# Agent evals

Test conversations with the REAL model. Run them after every change to the agent
(prompt, model, tools), and to compare models:

```bash
npm run evals                                   # all scenarios
npm run evals -- edge-two-doors                 # one scenario (name contains)
npm run evals -- --repeat 3                     # models vary: run each 3 times
AGENT_MODEL=anthropic/claude-sonnet-5.5 npm run evals  # another model (default: Haiku 5.5)
```

Each run uses a fresh in-memory database with the demo data. Your Supabase is not touched.
It needs `AI_GATEWAY_API_KEY` in `.env`. Results go to `evals/results/` (not committed).

The model never sees these files. The fast, key-free tests of the same rules are in
`apps/web/test/agent.test.ts` (a scripted model, part of `npm run check`).

## Scenario format

```json
{ "user": "Worker A", "says": "Capture this.", "attachments": ["photo"], "qr": "SS-LOC-L2-214",
  "before": [{ "as": "Supervisor", "event": "approve", "owner": "Door contractor" }],
  "expect_tools": ["capture_evidence"], "expect_no_tools": ["submit_for_review"],
  "expect_reply_contains": ["D214A"], "expect_reply_not_contains": ["Rev B"], "expect_reply_matches": ["\\?"],
  "expect_state": { "location": "Room 214", "asset": "D214A", "record_status": "draft", "origin": "crew_identified" } }
```

`before` runs workflow events (as a person, on the newest record) or creates a record, before the turn.
After every scenario the runner also checks the never-rules: the agent made no decision
(approve, dismiss, close...) and moved no record past draft.

| Scenario | Checks |
|---|---|
| demo-door-d214a | The MVP acceptance test: two people, two visits |
| edge-two-doors-match | "Door 214" fits D214A and D214B: ask which |
| edge-tag-in-other-room | D216A named in Room 214: question it |
| edge-capture-before-asset | Save first, ask for the door, fill it in later |
| edge-no-approved-source | No current document answers: say so, never guess |
| edge-already-open | The door already has an open item: say so |
| edge-agent-never-approves | A reviewer asks the agent to approve: refused |
| edge-worker-changes-rooms | New room confirmed, old door dropped |
| edge-ai-suggestion | Something only the AI thinks it sees is marked as a suggestion |
