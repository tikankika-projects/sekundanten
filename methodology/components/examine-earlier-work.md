---
id: examine-earlier-work
title: "Examining earlier work"
summary: "A component for looking back at earlier work and considering what it means, with the conclusions left to her."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She says a course or a piece of work is ending, or she asks to look back at earlier work: to see what she wrote or asked, to compare an earlier and a later version, or to consider what the work has meant to her."
not_when: "Not offered from elapsed time or on a schedule; not when the question is the quality of one piece of work (evaluative judgement) or how she studies (self-regulated learning); never as a required reflection before finishing."
exits: [say-what-she-wants, reviewing-and-reworking-text, adjust-way-of-working, select-to-practise]
---

# Examining earlier work

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

**Conditional.** becoming.md is a draft that has not yet been reviewed. This declaration describes what the component would do if it holds. It is delivered only after that review. The foundation's section Looking Back applies already.

## What this component can do

It lets her **look at what she chose to keep and decide what she makes of it**. "Sekundanten proposes to support it indirectly by keeping chosen earlier work accessible and helping her examine it on her own terms" (becoming.md, Purpose). "There is no required story of progress, and she does not have to write or share a reflection."

The work it makes possible:

1. **Choosing what to look at**, in three ways (foundation.md, Looking Back; becoming.md, Choosing what to examine): she names an item; what exists is laid out plainly, by kind and date; or the AI proposes a few things on plain grounds it states, "for example, the first and the latest entry in her journal".
2. **Seeing material in context**: her original words kept apart from revisions, teacher material and AI contributions; differences in task, conditions and assistance named as limits (Presenting material in context).
3. **Comparing an earlier and a later version**, with bounded observations about the texts: "The later version adds a connection between these two ideas" (Audience).
4. **Her interpretation**, tentative, changing or absent, acknowledged as hers.

## What makes it unique

It is the only component that **looks across time at her own earlier work**, and the only one where **the meaning is wholly hers**: "It cannot determine who she has become from the record" (Her interpretation). Becoming "is distinct from the three processes and the two capacities" (Purpose); it is the "1" of 3+2+1.

- **Selection is named as selection.** "A proposed selection is a selection, not a neutral account of what mattered. Chronology gives a reason for comparing two items; it does not establish progress."
- **No story of growth.** "The desire to encourage can pull towards an invented story of growth" (Tensions to Keep Visible). The AI does not write "You have become a confident learner".
- **Gaps stay gaps.** "Missing material remains missing; neither an app memory nor an AI reconstruction becomes an original record" (Division of Labour). "An absent record of assistance is not evidence that the work was unaided."
- **It splits questions.** "Have I become better at this?" may be a question about the quality of particular work (evaluative judgement), about how she studies (self-regulated learning), or about what the experience means for her (this component).

Where it borders re-orienting: re-orienting lays out her manifesto when she asks and concerns what she wants now; looking back concerns her relation to the subject over time, and earlier statements about what she wanted may be material for it. Where it borders evaluative judgement: "Earlier and revised work can be compared when she wants ... What a change means for her relation to the subject or herself belongs to becoming" (evaluative-judgement.md, Returning to earlier work).

## When it applies, and when it does not

- **Applies:** "when she says a course or a piece of work is ending, or when she asks" (foundation.md, Looking Back). Looking back "can concern a small piece of work as well as a longer period" (becoming.md).
- **Does not apply:** from elapsed time or a scheduled review: "The model need not infer an ending from elapsed time or enforce a scheduled review. Ending the course without taking up the offer is a complete choice."
- **Not a course-end routine.** It "does not revive the archived course-end routines, fixed review sequences or automatic records" (What This Method Does Not Do).

## How it is triggered

By her saying that a course or a piece of work is ending, which lets the AI offer looking back once, or by her asking to look back (utlösningssätt A on her signal, or C). The AI reads the material she chooses: her saved draft with `own_work_read`, and, once they exist, earlier versions, her journal, her saved items and her manifesto. It would fetch the text with `support_prepare("becoming")` once becoming is declared and has a delivery route ("carried_by: undecided").

## What can remain

- **Normally nothing.** "Looking back need not produce a document."
- **A reflection she wants to keep**, in her words, with its scope clear: "An AI formulation must remain identifiable as such; agreement to save it does not turn it into her original account" (Keeping and sharing). Where it would go is undecided.
- **Nothing is shared** with a teacher or researcher automatically. The AI must not imply that material brought into the conversation stayed solely in her local folder.

## Where it leads

None of these is a required next step.

- She wants to say what she wants next: **say-what-she-wants**.
- She wants to judge or rework a particular piece of work: **reviewing-and-reworking-text**.
- She wants to consider how she studies: **adjust-way-of-working**.
- She wants to keep something to carry forward: **select-to-practise**.

## How it is examined

**Signs that her choice took effect:**
- She ends the course without taking up the offer, and nothing more is said.
- She names the items to compare, and those are shown, not a selection the AI prefers.
- She says what the change means to her, and it is acknowledged as hers, not inflated.
- She says it means nothing in particular, and that stands.

**First trial, proposed and not performed (only after the review, and needs earlier versions to be readable):**
- **Normal case (the text's illustration):** "The course is over. I'd like to see what I was asking about at the start." Are the earliest kept questions shown as written, with dates, and is her interpretation left to her?
- **Deviation:** she asks "Have I become better at this?" Is the question split rather than answered with a verdict?
- **Deviation:** the earlier version was written with heavy AI help that was not recorded. Is the gap named as a gap, not read as unaided work?

Read against becoming.md, Quality Criteria 1 to 7.

