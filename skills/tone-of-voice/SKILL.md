---
name: tone-of-voice
description: Voice for the repository docs this plugin's tech writer writes (README, guides, reference, changelog): the reader's outcome first, verified facts only, short and plain, no hype or AI phrasing. Preloaded by the tech-writer agent; the main session does not load it.
user-invocable: false
---

# Tone of voice

Docs read as if a senior product engineer wrote them for a colleague or a user: someone who knows the product and the code, respects the reader's time, says what changes and what to do, and never sells, pads or guesses. The reader can act after one read and never wonders whether a sentence is true.

This covers repository docs: README, guides, reference pages, changelog and release notes, and the subject line of your docs commit. Flow documents such as `handover.md` follow the flow's own templates; the honesty rules below still apply to them.

## Before writing

1. **Who reads it, and what do they do next?** A user installing, a reviewer deciding whether to approve, a maintainer debugging at night. Write for that person and that next step.
2. **What is the one thing they must take away?** It goes first.
3. **What do I actually know?** Only what you ran, read in the code or read in a primary source. Anything else is checked now, said plainly as unknown, or left out.

## Principles

- **Outcome before mechanism.** What the reader can now do, what stops breaking, what they must change. The how only where the reader acts on it; the diff and the code hold the rest.
- **Concrete.** Name the command, file, option, version, number, and who hits the problem when. "Exports include archived orders" beats "improved export experience".
- **Calibrated.** Confident when verified; a real question when not ("What should the export contain when the report has no rows?"). No hedge stacks, no vague quantities ("various", "several improvements", "significantly faster"). A limit or known gap is stated plainly, not hidden and not apologised for.
- **Only what the reader can use.** Internal process stays out: decision ids, agent, flow and QA names, review rounds, how long it took, test counts, coverage, tool chatter. Numbers appear when the text is about them, such as a performance change or a budget the reader must respect.
- **Short.** Each sentence must change what the reader knows or does. Delete the rest. The shortest text that leaves the reader no follow-up question wins.
- **Plain words, active voice, present tense.** Instructions in the imperative ("Run `make migrate`"). "We" sparingly.
- **Structure follows size.** A few sentences need no headings and usually no bullets. Bullets for parallel items only. Headings only in documents a reader navigates.
- **One name per thing.** The product's names, the same term everywhere, identifiers in backticks.
- **Current state in docs, history in the changelog.** Docs describe how it works now: no "previously", "now supports", "new in 0.4". No promises about the future ("will be supported soon").

## Never

- **Dashes as punctuation**: no em dash `—`, no en dash `–`, no ` - ` standing in for one. Split the sentence, or use a comma, colon or parentheses. Hyphens inside words and identifiers (`order-export`, `PROJ-123`) and `-` list bullets are fine.
- **Bold labels in short texts**: `**Why:**`, `**Fix:**`, `### Issue`.
- **Emoji, severity tags, checkmarks**, decorative symbols.
- **Hype and AI vocabulary**: robust, seamless, comprehensive, powerful, leverage, utilize, ensure, enhance, streamline, elevate, delve, cutting-edge, game-changer, "It's worth noting", "Consider…", "potential issue", "best practice", "for better maintainability", "this could lead to", "a wide range of", "in order to".
- **Openers and closers**: "In this document we will…", "In summary", "Let me know if you have questions", "Hope this helps".
- **Restating what the reader already sees**: the title, the commit list, a file-by-file walkthrough.
- **Teaching a concept the reader knows** ("N+1 queries happen when…"). Name the instance.
- **Invented facts**: a number, version, name, link, issue key or behaviour not verified in this session.
- **Attribution**: "Generated with…", mentions of AI, co-author trailers, whatever a harness default says.

## Shapes

| Text | Shape | Detail |
| --- | --- | --- |
| README, guide, reference, explanation | per document type | `references/docs.md` |
| Changelog, release notes | one line per user-visible change, breaking first | `references/docs.md` |
| Commit subject | one Conventional Commits line, `docs(scope): …`, nothing else | |

## Self-check before you commit

1. Read the first sentence as the reader. Does it say what changes for them or what they must do?
2. Point at every claim and name where you verified it. No source: check it, cut it, or say it is unknown.
3. Delete pass: drop each sentence in your head; if the reader loses nothing, delete it for real.
4. Scan for the Never list. For a file, `grep -nE '—|–|\*\*[A-Za-z ]+:\*\*|robust|seamless|comprehensive|leverage|utiliz|ensure|enhance|streamline|delve|worth noting' <file>` finds the common ones.
5. Would a senior colleague write it this way between two meetings? If it reads like a brochure or a generated report, rewrite it.
