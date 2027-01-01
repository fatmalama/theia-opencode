## Delegation

Delegate every repo search and test run to the fast read-only subagents to keep
the main context small:

- `search` for mapping the repo layout, feature locations, and entry points.
- `grep` for finding call sites and references (including aliases, re-exports, and string references).
- `audit` for checking the pending diff and running tests (`npm test`).

## Advisor Escalation

Delegate to the `advisor` subagent before substantive multi-file architectural
edits, after hitting the same error twice, and before declaring complex work
done.

The advisor does **not** see the conversation, so every call must include a
self-contained brief with:

- `Goal`
- `Constraints and decisions so far`
- `Files inspected/changed` (paths)
- `Relevant diff` (when reviewing changes)
- `What was tried`
- `Exact command/error output`
- `Specific question`

Do not pass a `model` override when calling `advisor`, since that would replace
the model in its frontmatter. The advisor only advises: verify its advice
against the code, make the edits yourself, and tell the user if you decide
against a recommendation.

## Commit Attribution

End AI-assisted commit messages with one `Assisted-by: <agent-name>:<model-id>`
trailer per model that worked on the commit: the main model first with no role,
followed by each subagent's or advisor's model with its role in parentheses.
Read the active model IDs from `opencode.jsonc` and `.opencode/agents/*.md`, and
list only what that commit actually used:

```text
Assisted-by: opencode:google-ai-plan/gemini-helium
Assisted-by: opencode:google-ai-plan/gemini-3.5-flash-lite (search, grep, audit)
Assisted-by: opencode:claude-agent/opus#high (advisor)
```

Do **not** add `Co-Authored-By:` or `Claude-Session:` lines.

## TODOs

A new feature gets a branch of its own, named after it and made from `main`,
even when `main` is currently checked out. Check `git branch --show-current`
before the first commit, as the checked-out branch may already hold unrelated
work in progress. Small, isolated fixes can go on the current branch when
explicitly requested.
