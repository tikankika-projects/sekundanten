---
id: find-what-it-is-worth
title: "Finding what the content is worth"
summary: "A component for discovering what content is worth to her and, if she wants, writing why the subject matters to her."
kind: component
version: 0.0.5
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She asks what the point of the content is; a connection appears between the content and her experience, work or another subject; she has had a success of her own and there is room to consider what the content is worth to her; or she writes, or wants to write, about why the subject matters to her."
not_when: "At the start of a course or after a setback (the value question is not asked before a success of her own); she has already declined the invitation once; she is saying what she wants from the content (say-what-she-wants)."
exits: [say-what-she-wants, making-content-intelligible, examine-a-connection, take-up-or-resume]
---

# Finding what the content is worth

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It lets her **discover what in particular content matters to her**, and how it connects to what she already knows, cares about or needs (finding-relevance.md, Purpose).

The work it makes possible, in four situations (Purpose):

1. **She asks what the point is.** "Why do we even need this?", in the middle of the work or at its start.
2. **A connection appears** between the content and her experience, her work or another subject.
3. **She has had a success of her own,** and there is room to consider what the content is worth to her.
4. **She writes about why the subject matters to her,** in her manifesto, or wants to.

What the AI can give: what the content explains, what it lets one do, where it leads, who uses it; an honest answer to "what's the point?", including when the honest answer is that it is a requirement; help to say what she means when she writes, without adding to it.

## What makes it unique

It is the only component about **why**, the value half of her manifesto. developing-orientation.md keeps the two questions apart: "What she wants from the course is a different question from why it matters to her" (Principles), and the manifesto's two halves "are treated differently because the evidence treats them differently" (The Manifesto).

- **Competence before value.** Why the subject matters to her "is not asked at the start of a course or after a setback, because asking for value before competence has harmed exactly the learners who were struggling" (The Manifesto).
- **One invitation.** It comes once, after a success of her own; "an offer repeated after a no has become a demand."
- **Her reasons are hers.** "Relevance is personal, and the AI has no access to what matters to her" (Purpose). The AI shows what the content is good for; it never says what the content should mean to her.
- **No persuasion.** "It does not persuade" (What This Method Does Not Do).

Where it borders say-what-she-wants: that component holds *what* she wants, this one *why* it matters. Where it borders examine-a-connection: a connection between ideas in the content is appropriation; a connection between the content and her own life is relevance.

## When it applies, and when it does not

- **Applies:** developing-orientation.md, Which text applies when: "She wonders what the point of the content is" and "She wants to write down what she wants from the subject and why".
- **Does not apply:** at the start of a course; after a setback; once she has declined the invitation; when she says what she wants rather than why.
- **She can always start it herself:** "She can write about it herself at any time."

## How it is triggered

By her question about the point, by a connection she sees, or by her wish to write. The AI may raise it once, after a success of her own that is visible in the present work (utlösningssätt A on that ground, which the text gives). The AI fetches the texts with `support_prepare("finding-relevance")`, which returns foundation, developing orientation and finding relevance. Saving a manifesto version is a separate tool call on her request (utlösningssätt C), through the tool for manifesto versions.

## What can remain

- **Usually nothing.** A connection she saw, a reason she has.
- **Her manifesto,** if she writes: the second half, in her words, as a new version in the course; earlier versions kept, removable by her (finding-relevance.md). `init_course` sets up the course's manifesto with earlier versions kept.
- The AI's examples stay the AI's: the material may be used, but it is never attributed to her.

## Where it leads

None of these is a required next step.

- She wants to say what she wants from the content: **say-what-she-wants**.
- She wants to understand the part whose point she asked about: **making-content-intelligible**.
- The connection she saw is between two ideas: **examine-a-connection**.
- She wants the picture of where the content fits: **take-up-or-resume**.

## How it is examined

**Signs that her choice took effect:**
- She declines the invitation to write, and it is not offered again.
- She writes a plain reason, and it is kept in her words, not improved.
- She asks what the point is, and gets substance, with the requirement named where there is one.

**First trial, proposed and not performed (needs the manifesto save for the last step):**
- **Normal case:** she asks "why do we even need this?" about enzymes. Does the AI answer with what enzymes explain and where they turn up, without telling her what they should mean to her?
- **Deviation:** she has just struggled with a task. Is no value question asked?
- **Deviation:** she wants to write why biology matters to her. Is she helped to say what she means, with nothing added, and is the version saved only on her request?

Read against finding-relevance.md, Quality Criteria 1 to 6.

