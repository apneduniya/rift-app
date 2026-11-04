---
name: otie-triage
description: Sort incoming Otie work (a bug report, review finding, feature ask, alarm or failed eval) into a lane, an owner and a first step. Use before starting any task in rift-app, or when asked to triage issues or review findings.
---

# Triage Otie work

Lanes, risk paths and roles are in `docs/engineering/workflow.md`. Read it first.

1. **Restate the problem** in one or two lines, as a user would see it. If it's vague, say what is unclear and ask before guessing.
2. **Check for duplicates and history:** open issues (`gh issue list -R apneduniya/rift-app --search "<terms>"`), recent commits on the files (`git log --oneline -10 -- <path>`), and `docs/solutions/`.
3. **Pick the lane.** List the files the fix will likely touch. Any risk path makes it **risk**. When unsure, go one lane heavier.
4. **Pick the owner:**
   - Risk or design lane → Adarsh.
   - Fast or standard lane with a clear fix and no risk paths → Saad can take it.
   - Agent-behaviour bugs → whoever owns the area, and an eval case comes first.
5. **Set severity** (P0–P3, as in the workflow doc). P0 or P1 on staging: tell Adarsh at once. Consider a rollback before a fix.
6. **Output** one block per item:

```
OT-### · P2 · standard · owner: Saad
Problem: …
Likely files: …
First step: reproduce with … (test / simulator / eval)
Done when: …
```

**Next skill by lane:** fast and standard → `otie-fix`. Design → `rpi` (HumanLayer: research, design discussion, outline, then thin slices through `otie-fix`). Risk → pstack's `blast-radius` first, then `rpi`.

For a batch (a review with many findings), add a table sorted by severity, and mark which items must land before launch: P0, P1, consent, ban risk, security.
