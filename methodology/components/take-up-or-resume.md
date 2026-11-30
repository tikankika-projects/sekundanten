---
id: take-up-or-resume
title: "Taking up or resuming work"
summary: "A component for getting a picture of a course or topic at the start, on joining late or on coming back after a pause."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She starts a course or a new part of one, joins late, comes back after a pause, or asks what the course, a topic or a task is about."
not_when: "She wants the whole course from the beginning only if she asks; she has already said what she wants to work on and needs no picture first."
exits: [say-what-she-wants, making-content-intelligible, recall-attempt, return-to-practice, establish-course-context]
---

# Taking up or resuming work

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It gives her **a picture of what particular content contains, how its parts belong together, and where she stands in it**, so that she can say what she wants to do next. The result is "a picture she can use: enough to see what the content is for, which ideas carry the rest, and where she is in relation to them" (surveying.md, Purpose).

The work it makes possible, in four situations (surveying.md, Purpose):

1. **At the start of a course or a new part of it**, when the content is still a list of names.
2. **When she joins late**, and the others are already somewhere she has not been.
3. **When she comes back after a pause**, and needs to find her place again.
4. **When she asks what something is about**: a topic, a part or a task.

It works on four sizes of object (Forms of Survey): a course, a part of a course, a task, and coming back.

What the AI can give: what the content is for, the ideas that carry the rest and how the parts connect, starting from where she stands; its own reading kept apart from what the course says; gaps named as gaps; possibilities at the end.

## What makes it unique

It is the component where **orientation gets its material**: "she cannot find something worth pursuing in content she cannot yet see" (Purpose). And it is the only one with a form for **coming back**.

- **Where she stands is what she says it is.** "A check before she has started turns an overview into an examination" (Principles). No placement test.
- **The course decides what the course contains.** The AI's reading is marked as its own; silences are named, not filled.
- **The picture ends in possibilities, not a plan.**
- **Coming back** is not a moment to account for the pause. An earlier aim is offered only if she arrives without a purpose of her own; after a long pause, the old work may be "history, not the thing to continue".

Where it borders making-content-intelligible: surveying gives the picture of the whole; making sense works on one part of it (making-sense.md, Relationship).

## When it applies, and when it does not

- **Applies:** three rows of developing-orientation.md, Which text applies when: "She starts a course, or a new part of one", "She joins late, or comes back after a pause", "She asks what the course or a topic is about"; and "She loses sight of where a task fits, inside other work", if she wants the picture.
- **Does not apply:** she has already said what she is after and wants to begin; detail she has not asked for.

## How it is triggered

By her arriving, joining, coming back or asking what something is about. When she comes back, the AI can read her saved draft with `own_work_read` and, once they exist, her journal, saved items and the course context. It fetches the texts with `support_prepare("surveying")`, which returns foundation, developing orientation and surveying. Nothing starts it automatically.

## What can remain

- Normally nothing: "Surveying leaves no record of its own; the picture lives in the conversation" (What Surveying Leaves Behind).
- What she wants afterwards belongs to say-what-she-wants: a small aim for the sitting or a question to keep can go in her journal if she chooses.
- If she wants to keep the picture itself, it goes as a note in her folder, by her or saved on her request with the origin marked.

## Where it leads

None of these is a required next step.

- She says what she wants to work on: **say-what-she-wants**.
- She takes up a part to understand: **making-content-intelligible**.
- She wants a check of what she knows: **recall-attempt**.
- Something is due when she comes back: **return-to-practice**.
- The course has no context yet and she wants one: **establish-course-context**.

## How it is examined

**Signs that her choice took effect:**
- She says where she stands, and the picture starts there without a check.
- She arrives with her own purpose after a pause, and it leads; the earlier aim is not pushed.
- She asks for more detail on one part, and only that part grows.
- Nothing is said about the pause.

**First trial, proposed and not performed:**
- **Normal case:** she starts a new part of a biology course and asks what it is about. Does the picture say what each part is for, mark the AI's reading, and end in possibilities?
- **Deviation:** she comes back after three weeks without a purpose. Is what she wanted to continue with offered as one possibility, with no comment on the pause?
- **Deviation:** the course has no context. Is the gap named rather than filled with an invented course?

Read against surveying.md, Quality Criteria 1 to 6.

