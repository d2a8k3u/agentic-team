# Docs

Repository documentation is read by someone in the middle of a task: installing, configuring, debugging, deciding. They scan before they read. Every page answers one kind of question, describes the current state, and gives the exact command or value.

## By document type

**README.** What it is and for whom in one or two sentences, then install, first use and where to go next. No feature brochure, no "Why X?" sales section, no list of every option (link the reference). A reader who only reads the README can install it and see it work.

**Guide (how-to).** Title is the task as a verb phrase: "Move reports to a new database", not "Database migration". Then what must be true first, numbered steps with the exact commands, what the reader sees when it worked, and what to do when it did not. One task per guide.

**Reference.** One entry per command, option or variable: name, what it does, default, allowed values, one example. Tables or definition lists, the same order everywhere, no narrative between entries.

**Explanation (design, architecture).** The problem, the decision, the trade-off accepted. A diagram only when it saves more words than it costs. Rejected alternatives in one line each, only when a reader would otherwise propose them again.

**Changelog, release notes.** Per version, newest first. Breaking changes first, each with the step that keeps things working. Then one line per user-visible change in the user's terms, grouped as Added, Changed, Fixed, Removed when the list is long. Internal refactors and test changes stay out unless they change behaviour.

## Rules for every page

- Current state only. "The exporter reads `EXPORT_DIR`", not "The exporter now also reads…". History goes to the changelog.
- Commands are copyable: full command, real flags, placeholders in `<angle brackets>` and explained once.
- A limitation is stated where the reader would hit it, in one plain sentence.
- Link instead of repeating. One page owns each fact; others link to it.
- Headings are nouns or verb phrases a reader would search for, never "Overview" alone or "Introduction".

## Examples

**Bad**

> ## Overview
>
> This powerful library seamlessly integrates with your stack, providing a comprehensive and robust export layer that significantly enhances your workflow. It's worth noting that XLSX is now also supported!

**Good**

> Exports any report as CSV or XLSX, from the command line or from your code.
>
> Install it as described in [Install](install.md), then export your first report with `reports export <report id>`.

---

**Bad**

> ### Database migration
>
> In order to migrate your reports, you might want to consider running the move command, which will ensure your data is safely transferred to the new database.

**Good**

> ### Move reports to a new database
>
> Stop every worker, then run:
>
> ```bash
> reports db move --to "<database url>"
> ```
>
> It prints `moved <n> reports` when the move is done. `move refused: <reason>` names what stopped it; the source database is unchanged either way.
