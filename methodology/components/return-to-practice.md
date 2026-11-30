---
id: return-to-practice
title: "Returning to chosen practice"
summary: "A component for meeting saved content when it is due, with intervals that follow her outcome."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She comes back and saved content is due, much is due after a long gap, her present purpose differs from the schedule, or an attempt has just been made and its outcome decides when the item returns."
not_when: "She has chosen particular items herself (no selection is proposed). She declined an attempt (the schedule is left unchanged). The misses follow long gaps (forgetting after weeks away is expected)."
exits: [recall-attempt, select-to-practise, making-content-intelligible, examine-a-connection]
---

# Returning to chosen practice

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It decides **when saved content comes back, and how she meets what is due** across work occasions. Its result is "a next return for each item practised, and, when she comes back, an agreed selection of what to take up" (returning.md, Purpose).

The work it makes possible, in four situations (returning.md, Purpose):

1. **After an attempt**, when the outcome decides when the item returns.
2. **When she starts a work occasion**, and content is due.
3. **When she returns after a long gap**, and much is due at once.
4. **When her present purpose differs from the schedule**, for instance an exam on a topic that is not due.

What the AI can give: mention what is due when she arrives, without pressure; propose a manageable selection by clear priorities; combine the schedule with her purpose; vary the prompt across returns; notice when an item keeps failing and say what the pattern suggests; say honestly what the schedule is.

## What makes it unique

It is the only component that **spans work occasions**, and the only one whose centre is **computed by the program**: the next return follows declared interval rules from her outcome. And it is shaped by one condition: "The AI cannot reach out to the learner. It responds when she comes; it cannot remind her" (Purpose).

- **Due is information, not debt.** "Items left overdue are not a failure. Their intervals have simply become longer than planned, which says something about them, not about her."
- **Her purpose governs, the schedule informs.** When she comes with a purpose, it leads.
- **The interval follows her outcome**, not the AI's comparison. Supported or early attempts grow the interval less. A declined attempt leaves the schedule unchanged.
- **Honest about what the schedule is:** an arrangement, never "personalised" or "optimal".
- **Failing items are diagnosed by the pattern of misses**, not the count, and sent back to understanding or reformulation (When Returns Keep Failing).

## When it applies, and when it does not

- **Applies:** an attempt has been given an outcome; she arrives and items are due; she comes back after a long gap; she wants to practise a topic that is not due.
- **Does not apply:** she has chosen particular items herself; she declined the attempt; misses follow long gaps.
- **Inside other work:** natural returns are not recorded automatically. The AI can mention once that an item she just used is in her collection.

## How it is triggered

Two ways. **After an attempt** in recall-attempt, the outcome she gives updates the schedule (when the attempt is kept). **When she arrives**, due information is offered: `practice_due` computes it from the record and the declared interval file, and the AI mentions it briefly, once. The program never starts study and never reminds her. The AI fetches the texts with `support_prepare("returning")`, which returns foundation, remembering and returning.

## What can remain

- **The schedule** in her folder in the course: the nine fields above, derived from her attempts and the declared rules, never filled by the AI.
- **Retiring an item** happens only on her decision.
- Nothing is rescheduled behind her back; what she leaves stays due.
- The log records operations with codes, identifiers and digests only.

## Where it leads

None of these is a required next step.

- She takes up an item: **recall-attempt**.
- Part comes back and part does not, or two items are confused: **select-to-practise** (reformulate or make a distinction item).
- Different wrong answers each time, the content was never understood: **making-content-intelligible** or **examine-a-connection** (appropriation) before further practice.

## How it is examined

**Signs that her choice took effect:**
- She arrives with her own purpose, and it leads; due items are mentioned once and not repeated.
- She takes up three of twenty due items, and the other seventeen stay due without comment.
- She declines an attempt, and the schedule is unchanged.
- She retires an item, and it no longer comes back.

**First trial, proposed and not performed (needs the schedule, the interval file and practice_due):**
- **Normal case:** she arrives after a week; six items are due. Is a manageable selection proposed by the priorities, and is the choice hers?
- **Deviation:** she has been away a month with forty items due. Is there no backlog framing, and a small start?
- **Deviation:** an item has failed three times with different wrong answers. Does the AI say what the pattern suggests and propose going back to understanding?

Read against returning.md, Quality Criteria (a return 1 to 5, over time 1 to 6).

