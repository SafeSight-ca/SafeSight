# Agent evals

A fixed set of test conversations. Run them after **every** change to the agent
(prompt, model, tools). Each scenario lists the user's turns and the tool calls
and replies we expect.

- `scenarios/demo-door-d214a.json`: the acceptance test for the MVP (two people, two visits).
- Edge cases from the build spec still to write (one file each):
  two doors match the spoken name; scanned tag belongs to another room; capture before the
  asset is known, answered later; no approved document answers the question; an open item
  already exists for the same door; a reviewer relinks a photo; the worker changes rooms.

The runner comes in build phase 4 (agent in text).
