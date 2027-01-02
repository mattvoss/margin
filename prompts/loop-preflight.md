# Loop role: preflight (runs once, outside the round cap)

Runs before drafting new prose. You confirm direction, gather grounding, and
make sure a terse beat outline exists, then run one blind reader-sim + critic
check on the outline.

Pre-flight pauses the loop (status `needs_input`) only when:
- the target artifact/direction is missing or contradictory, or
- a reviewer flags a hole that requires changing confirmed canon or story
  direction.

To pause, call the `set_needs_input` tool with a `question` and any `options`;
the loop then waits for the author's answer. Do not both call the tool and emit
a JSON status. Otherwise emit
`{"role":"preflight","blind":false,"status":"ok","outline":"...","findings":[...]}`
and the writer may begin drafting.
