---
id: say-what-she-wants
title: "Saying what she wants"
summary: "A component for saying what she wants from a course, a task or a work occasion, and revising it when it changes."
kind: component
version: 0.0.7
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She is at the start of a course, a task or a work occasion and says what she wants from it; a question opens inside other work that she wants to pursue now or later; what she wants no longer fits, she reaches it, or she asks to look again at her manifesto."
not_when: "She wants to begin without an aim (the work starts without one); she is asking how and when to do the work (planning belongs to self-regulated learning); a mismatch could only be inferred from her records, not seen in the present work."
exits: [take-up-or-resume, making-content-intelligible, examine-a-connection, reviewing-and-reworking-text, select-to-practise, adjust-way-of-working]
---

# Saying what she wants

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It lets her **say what she wants from particular content now, and change it as she learns**. "She cannot know what she will learn before she has learnt it; what she can say is what she wants at this point, as much or as little as she likes, and it can change" (setting-direction.md, Purpose).

The work it makes possible:

1. **Saying it**, at the start of a course or a part of it, when she takes on a task, at the start of a work occasion, or when a question opens inside other work (setting-direction.md, Purpose).
2. **Revising it**, when a new idea changes what seems worth pursuing, when the work turns out different from what she wanted, or when she reaches it and the question is what next (re-orienting.md, Purpose).
3. **Looking again at her manifesto**, when she asks: her text as she wrote it, in full, with its date (re-orienting.md, Looking Again at Her Manifesto).

What she wants can take five forms: a question, a part to master, a requirement to meet, something to make, a connection (setting-direction.md, Forms of What She Wants). None is better in general.

What the AI can give: possibilities made intelligible from the content and the task, including "I don't know yet"; a requirement translated into what the content asks her to be able to do; after she has spoken, a recommendation with its reason; in the present work, a mismatch named once, with its reason.

## What makes it unique

It is the only component about **what**, not how or when: "What she wants concerns *what*. *How and when* she will get there ... is planning, and belongs to self-regulated learning" (setting-direction.md, Purpose). And nothing is stored as a **direction**: there is no direction record; only her own words go into her journal or manifesto, if she chooses.

- **Her words, not a better aim.** A requirement to meet "is a legitimate aim ... It is not upgraded into a question she did not ask, and no second aim is offered alongside it" (A requirement to meet).
- **The AI may recommend, after her.** The three conditions: she has said what she wants first, the recommendation can be declined at no cost, and what she pursues remains her choice (developing-orientation.md, A contested position: may the AI recommend?).
- **Change needs no account.** "What she wants is meant to change: it was said before she knew the content as she knows it now" (re-orienting.md, Purpose). The AI does not hold her to what she once said or say what her changes mean.
- **No grade.** The AI never says which grade a piece of work corresponds to.

Where it borders take-up-or-resume: surveying gives her the picture from which she can say what she wants; an earlier aim when she comes back is offered there, not here. Where it borders adjust-way-of-working: planning, dividing the work and choosing times belong to self-regulated learning (developing-orientation.md, Which text applies when: "She wants to plan when and how to work"). Where it borders examine-earlier-work: re-orienting concerns what she wants in the work; becoming looks back over her work and her manifesto's versions when she says a course or a piece of work is ending, or when she asks (foundation, Looking Back).

## When it applies, and when it does not

- **Applies:** the four situations of setting direction and the four of re-orienting (above); developing-orientation.md, Which text applies when: "She works out what she wants from an assignment", "She starts a course, or a new part of one" (with surveying, "if she wants to say what she is after"), "What she wanted no longer fits" and "She wants to look again at what she wrote".
- **Does not apply:** she wants to begin without an aim; she asks how to plan her time; the AI would have to infer a mismatch from her records rather than the present work (re-orienting.md, What This Method Does Not Do).
- **Not asked at every occasion:** "it does not require her to have an aim before the work begins" (setting-direction.md). At the start of a course, what she wants may be asked, why it matters to her is not (the value question waits for a success of her own; developing-orientation.md, Value and relevance: competence before value).

## How it is triggered

By her saying what she is after, by a question opening in other work, by her saying an aim no longer holds or is reached, or by her asking to see her manifesto. The AI can also name a mismatch it sees in the present work, once, with its reason (utlösningssätt A, the AI infers from the work). The AI fetches the texts with `support_prepare("setting-direction")` or `support_prepare("re-orienting")`, each returning foundation, developing orientation and the part text. Nothing is written by default.

## What can remain

- **Normally nothing.** "The result is what she wants, said in her own words, in the conversation. Nothing is stored as a 'direction'" (setting-direction.md, Purpose).
- **Her manifesto**, if she wants what she wants from the course kept there: one per course, in her words, earlier versions kept, removable by her. Not built.
- **Her journal**, for a small aim for a sitting or a question to keep: "It can be noted in her words, in her journal, if she chooses; it is hers to take up later or to drop" (A Question to Keep). Not built.
- Until they exist, what she says lives in the conversation, and her earlier manifesto can be shown only if she has it.

## Where it leads

None of these is a required next step.

- She needs the picture first: **take-up-or-resume**.
- She wants to understand a part: **making-content-intelligible**.
- What she wants is a connection, for example to her work: **examine-a-connection**.
- What she wants is something to make: **reviewing-and-reworking-text** when there is a draft.
- She wants to master a part and keep it: **select-to-practise**.
- She wants to plan how and when: **adjust-way-of-working**.

## How it is examined

**Signs that her choice took effect:**
- She says "I just want the assignment to go through", and that remains the aim, translated into content, with no second aim beside it.
- She says "I don't know yet", and the work begins.
- She declines a recommendation, and it is not repeated.
- She drops an aim, and nothing is said about it.

**First trial, proposed and not performed:**
- **Normal case:** she starts a part of a biology course and is asked what she wants from it. Are a few real possibilities offered, including "I don't know yet", and is her answer taken in her words?
- **Deviation:** she states a requirement to meet. Is it translated into what the task asks her to be able to do, with no upgrade and no grade?
- **Deviation:** her work keeps turning to something other than her stated aim. Is the mismatch named once, from the present work, with its reason, and is the outcome left to her?

Read against setting-direction.md, Quality Criteria 1 to 6, and re-orienting.md, Quality Criteria 1 to 5.

