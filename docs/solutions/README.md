# Solutions: lessons that should not be learned twice

When a bug, review finding or surprise teaches something the next person or agent would otherwise rediscover, add one file here: `YYYY-MM-DD-short-slug.md`. Agents search this folder before fixing a bug in the same area (`otie-fix` step 1).

Before writing one, ask whether a stronger fix exists: a type or architecture change, a lint rule, a test, or an eval case. Write the entry anyway when the lesson is about judgement and can't be checked by code.

## Format

```markdown
# <the lesson in one line>

- **Area:** packages/… or the flow
- **Found by:** OT-### / PR # / incident
- **Symptom:** what went wrong, as a user or reviewer saw it
- **Cause:** the actual root cause
- **Fix:** what changed, and the test or eval that now guards it
- **Rule for next time:** one or two lines an agent can follow
```
