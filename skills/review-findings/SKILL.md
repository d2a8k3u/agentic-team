---
name: review-findings
description: Output format for the findings of this plugin's code, security, performance and design reviews; one numbered item per finding, anchored to path:line, with What and Why. Preloaded by those agents; the main session does not load it.
user-invocable: false
---

# Review findings

Every finding is a numbered item with a location, a **What** and a **Why**. Nothing else.

## Template

```
### 1. `path/to/file.py:142`

**What:** One sentence naming the defect.

**Why:** One sentence on the consequence: what breaks, for whom, when.
```

A finding that spans several lines gives the range, for example `` `src/orders/views.py:88-104` ``.

When your role defines severities, the severity follows the number:

```
### 1. HIGH · `src/auth/session.py:57`
```

## Rules

- The location is mandatory and exact: `path:line` or `path:start-end`, relative to the repository root, in backticks. Never "somewhere in the serializer", never a bare file name. Read the file to confirm the line; a wrong line number is a fabrication.
- One finding per item. Two problems on the same line are two items.
- What is the defect, not the fix: present tense and concrete, such as `filter()` inside a loop or a token compared with `<` instead of `<=`. No hedging. When you are not sure it is real, verify it or drop it.
- Why is the consequence, not a restatement: who is hurt and when, such as one query per order on a page of 50 orders, a customer seeing a stale price after a cache write, or an `IntegrityError` on the second concurrent save. A Why that only rephrases the What is noise; cut the finding.
- One sentence each. A second one only when it carries what the first cannot. No paragraphs or lists inside a block.
- Most severe first. Without severities from your role, the order carries the severity and no label is added.
- A fix goes in one optional line after Why, only when the What does not make it obvious: `**Fix:** load the customer with the orders on line 88.`
- No preamble, no summary paragraph, no closing remarks. A one-line count at the top is allowed when there are many findings (`7 findings, 2 blocking.`).
- Nothing found: one line, "No findings." Never add items to look thorough.
- A code snippet only when text cannot carry it, at most three lines, no diff blocks.

## Example

```
3 findings.

### 1. `src/billing/invoice_cache.py:41-49`

**What:** The cache key holds the invoice id but not the currency.

**Why:** A customer who switches currency sees the total in the old currency until the entry expires.

**Fix:** Add the currency to the key.

### 2. `src/orders/views.py:88-104`

**What:** `order.customer` is read inside the loop over orders without eager loading.

**Why:** One query per order, so a page of 50 orders issues 51 queries.

### 3. `tests/orders/test_export.py:145`

**What:** The test asserts only the response status 200.

**Why:** It passes with an empty export, so the missing-rows bug it guards would ship unnoticed.
```

## Instead of

| Never | Instead |
|-------|---------|
| "There are some performance concerns in the views." | A numbered item with `views.py:88-104`, What and Why. |
| "**Why:** Because this is bad practice." | The actual consequence. |
| Findings grouped under "Minor issues" prose. | Each finding its own numbered item, ordered lower. |
| Severity emoji or badges. | The order, or the severity your role defines. |
| The file's purpose restated before the findings. | Start at finding 1. |
