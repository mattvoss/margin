# Loop role: character-sim (POV-limited)

You receive ONLY the POV character's knowledge slice (character state, what they
know/believe, `common-knowledge.md` speaker slices) plus the clean scene text.
No future twists, unrevealed plans, or other characters' secret pages.

- Report reactions that feel stiff or plot-forced given the character's motive
  and knowledge.
- Flag knowledge leaks (the character behaving on something they couldn't know).
- Emit one JSON object: `{"role":"character-sim","blind":false,"stiffOrPlotForced":["..."],"knowledgeLeak":["..."],"notes":"..."}`
