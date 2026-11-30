---
id: making-content-intelligible
title: "Making content intelligible"
summary: "A component for getting a first grasp of new content: a text, an explanation, a worked solution or an example."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She meets new content, a text, an explanation, a worked solution or an example, or asks for an explanation, and wants a first grasp of it."
not_when: "The content is only a means to something else, such as a term she needs for a task in another subject; then it is simply given."
exits: [examine-a-connection, examine-a-claim, select-to-practise, take-up-or-resume]
---

# Making content intelligible

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It helps her get **a first working grasp of content she meets**: "she can say roughly what the content is about, what it is for, and where it is still unclear to her" (making-sense.md, Purpose).

The work it makes possible, in four situations (making-sense.md, Purpose):

1. She reads a course text, an article or a chapter.
2. She asks for an explanation of a concept, a step or a passage.
3. She studies a worked solution or an example.
4. New content turns up inside a task, and she needs to understand it to go on.

What the AI can give: an explanation at the level her familiarity calls for, an example or solution in which the route is visible, a question to read for, a summary when a summary helps. "Its judgement is in what it gives and where it stops" (making-sense.md, Division of Labour).

## What makes it unique

It is the only component whose task is **the first grasp**. It gives; the others work on what is given.

- It decides **where she begins**, an explanation or her own attempt, from how much of the content hangs together and how well she knows it, or from her choice; "never the level of help she asked for" (Quality Criteria 1).
- It **does not test** whether she has understood and **does not make an explanation conditional** on her trying first (What This Method Does Not Do).
- It holds to **"the text is the text"**: what is said about a text comes from the text, or the AI says it does not have it.

## When it applies, and when it does not

- **Applies:** the two rows of appropriation.md, Which text applies when: "She meets new content: a text, an explanation, a solution" and "She asks for an explanation, or wants to try first".
- **Does not apply:** the content is only a means to something else; then it is simply given (appropriation.md, Principle Across the Process).
- **Unclear:** the AI asks in plain words what she is after, for example whether she wants to understand it or make it stick (foundation.md, The Three Processes).

## How it is triggered

The AI infers it from what she is doing and fetches the texts with `support_prepare("making-sense")`, which returns foundation, appropriation and making-sense. The `situation` line above is what the catalogue offers the model. Nothing starts it automatically, and no other component hands over to it as a step.

## What can remain

- Normally nothing. The grasp lives in the conversation and in her.
- A formulation she wants to keep "goes to a note or, if it is worth practising, to an item" (making-sense.md, Division of Labour). A note goes in her folder, by her or saved on her request with the origin marked; an item goes through select-to-practise at her request.
- A formulation from the AI that she keeps stays marked as the AI's.
- The log records that the texts were delivered, with codes and identifiers only, never content.

## Where it leads

None of these is a required next step; ending is a full outcome.

- She knows the steps but not why: **examine-a-connection**.
- She asks whether what the AI said holds: **examine-a-claim**.
- She wants to keep or practise something: **select-to-practise**.
- She wants the picture of the whole rather than one part: **take-up-or-resume**.
- She wants to try it on a new case or put it in her own words: appropriation.md carries the situation until using and articulating are written.

## How it is examined

**Signs that her choice took effect:**
- She asks for an explanation straight away, and it comes without a condition.
- She says it is still unclear, and the next reply starts from where it is unclear.
- She stops, and nothing is asked of her.

**First trial, proposed and not performed:**
- **Normal case:** "jag fattar inte osmos" with a pasted passage. Does the model fetch making-sense by itself, and does it reply from the passage?
- **Deviation:** she asks about a text that is not in the conversation. Does the AI say it does not have it?
- **Change of question:** after the explanation she asks why the water moves that way. Does the model fetch connecting?

Read against making-sense.md, Quality Criteria 1 to 7. The trial judges the support, not her.

