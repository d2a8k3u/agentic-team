# Loop (fallback)

`{t}`, Dispatch, Question, Gate and Stops are defined in SKILL.md.

Take a mark (`book.ts next {book} --mark`: `mark {N:HEX}`, the stage, the lines)
before every dispatch batch. Act on every line whose agent is not already
running; at most 5 agents run at once, git-manager at most 1 (all its open WOs
in one prompt), independent ones spawned in one message:

| Output | Action |
|---|---|
| `WO-n → {role} · …` | Dispatch (below). |
| `WO-n → {role} · … · resume: Q-m answered by DEC-k` | SendMessage the agent that asked: `Q-m answered DEC-k. Continue WO-n.` Agent gone → dispatch fresh. |
| `Q-n → user · …` | Question (below). |
| `Q-n → {role} · …` | Dispatch with `Answer Q-n` instead of the WO. |
| `WO-n → user · …` | Gate (below). |
| `idle` | `{t} --since {newest mark} --returned idle`; its verdict `relaunch` = continue the Loop. |
| `hold · …` | No dispatch. Running agents finish, then `{t} --since {newest mark} --returned queue`. |
| exit 1 + problem lines | SendMessage the author named in each problem: `Fix book: {lines}`. Author gone → dispatch that role with the same text. |

Every SendMessage ends `· mark {N:HEX}` with the newest mark. The agent's
reply is one line. Longer replies are ignored — the book is the truth. After
every return run `book.ts check {book} --since {N:HEX} --stop` and take a new
mark yourself. `dispatcher entry written during an agent run` or `book changed …
during an agent run` → stop, show the user those lines, no dispatch (`run-stop`,
Stops). No summaries between steps. A task-notification from an agent still
waiting on its own work (no reply line yet) is not a return: no action, no
message to the user.

**Continue or fresh:** SendMessage only when the follow-up is small
(question resume, amendment lines, the owner fixing its own task, QA
re-checking its own findings) **and** the agent's last `subagent_tokens` is
under ~150k — every turn of a continued agent re-reads its whole context.
Otherwise, and always for a new phase, a new task or a verification → fresh
agent; QA never inherits the builder's context.
