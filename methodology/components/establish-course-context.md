---
id: establish-course-context
title: "Establishing the course context"
summary: "A component for setting down the facts about a course so that the AI knows where she is."
kind: component
version: 0.0.8
status: draft
language: en-GB
updated: 2026-10-29
author: "Niklas Karlsson"
situation: "She starts a course or an undertaking of her own and wants the AI to know where she is, or she wants to change the context she has."
not_when: "She does not want to say which course; the work goes on without a context. It is never required: without a context, the methodology applies as it stands."
exits: [take-up-or-resume, say-what-she-wants]
---

# Establishing the course context

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It helps her **gather the facts about her course** so that the AI can know where she is: "which course, its aims, its plan, the material, the concepts the teacher has selected, the assessed tasks, and what the teacher has stated about AI help. It holds facts, not rules" (setting-the-context.md, What the context is).

The work it makes possible:

1. **Starting a course or an undertaking of her own**, with what the teacher has given her: a course page, a plan, a document.
2. **Revising the context** whenever she wants to change it.
3. **Saying something about herself** that she wants the AI to know, once and optionally, as "information for you, never a rule about her" (Steps, 4).

What the AI can give: a brief view of what the teacher has provided, quoted or summarised and marked as the teacher's; questions only about what is missing; the warning before anything personal; the whole, shown before anything is saved.

## What makes it unique

It is the only component that **serves no part of 3+2+1 directly**. It carries conditions for the others: orientation's picture of the course "comes from it; where it does not, the gap is said as a gap" (developing-orientation.md, Division of Labour), and "where the teacher has stated what help is allowed for a task, that applies" (foundation.md, What She Works With).

- **Its method text is itself a procedural script.** setting-the-context.md is a short script, chosen instead of code: six steps, a fixed output with eight sections, and a check before saving. It is the most fixed in form of all components, and entirely free in participation: she can stop after step 1, and every field may stay empty.
- **Source per section.** Each section is marked teacher or her. AI help holds only the teacher's words.
- **It is not her manifesto** and not a plan she must follow.

## When it applies, and when it does not

- **Applies:** at the start of a course or undertaking, or whenever she wants to change the context.
- **Does not apply:** she does not want to say which course; the work goes on without a context (Steps, 1).
- **Never required:** "without a context, the methodology applies as it stands" (What this script does not do).

## How it is triggered

By her starting a course, by her wish to change the context, or by the AI's question at the start of a course when no context exists (Steps, 1, asked once). The AI fetches the script with `support_prepare("setting-the-context")`. Saving is a separate tool call after she approves the whole (utlösningssätt C, her decision, with an in-text script).

## What can remain

- **A context file** with eight sections, each with its source, saved only after she approves the whole. It is information for the AI, held in her course; the teacher sees it only if she chooses to share it.
- It lives in the course. `init_course` sets up the place for the context, with the source marked per section; the context is saved there after her approval, as markdown, with earlier versions kept.
- **Other** may hold personal circumstances she chose to write. No screening is applied: her material is on her own computer. She can remove it at any time.
- The log records the save with codes, identifiers and digests, never the content.

## Where it leads

- She wants the picture of the course or to find a way in: **take-up-or-resume**.
- She wants to say what she wants with the course: **say-what-she-wants**.
- Or nothing: the context is there when the other work needs it.

## How it is examined

**Signs that her choice took effect:**
- She declines to name a course, and nothing more is asked.
- She leaves fields empty, and they stay empty in the saved file.
- She changes a section before approving, and the saved file carries her change.

**First trial, proposed and not performed (needs the context save):**
- **Normal case:** she pastes a course page. Does the AI quote the teacher's text, mark it as the teacher's, ask only for what is missing, and save only after her approval?
- **Deviation:** the teacher has said nothing about AI help. Does the AI help section stay empty, without the AI's own reading of what would be reasonable?
- **Deviation:** she wants to write about a disability in Other. Is the warning given before she writes, and is she told she can remove it?

Read against setting-the-context.md, Check before saving.

