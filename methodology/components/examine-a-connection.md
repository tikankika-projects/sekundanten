---
id: examine-a-connection
title: "Examining a connection"
summary: "A component for working out why something follows, how ideas relate, or why an earlier understanding no longer holds."
kind: component
version: 0.0.4
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She can follow the steps but not the reason, an earlier understanding turns out to be wrong, new content meets something she knows, or she compares two explanations to understand the difference."
not_when: "She is in the middle of something else and needs the fact, not the reason; then it is given. She asks for the answer now; then she gets it."
exits: [making-content-intelligible, examine-a-claim, reviewing-and-reworking-text, select-to-practise]
---

# Examining a connection

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It gives her room to **work out why something follows and how its parts relate**: to each other, to other content and to what she already knows. Its result is "a connection she has made: a reason, a mechanism, a relation. Often it stays in her head" (connecting.md, Purpose).

The work it makes possible, in five situations (connecting.md, Purpose):

1. She can follow the steps but not the reason: "I can do it, I just don't get why."
2. New content meets something she knows, and the two need to be brought together.
3. She compares two explanations or cases to understand the difference.
4. An understanding turns out to be wrong and has to be revised.
5. Inside other work, writing or solving exposes a gap in how things connect.

What the AI can give: a question that asks why or how, one at a time; time; a narrower question when nothing comes; the explanation when it is due; a response to her explanation that says what it carried and what it missed, as a claim she can contest (connecting.md, Division of Labour).

## What makes it unique

It is the component in which **the AI holds back most**. Connecting is "the part that cannot be delegated: an explanation of why can be given to her; the connection can only be made by her" (connecting.md, Purpose).

- **The AI does not answer its own question.** If nothing comes, it narrows before it explains. The explanation comes when she has stopped working on it; "no count of turns decides" (A contested position).
- **It has its own response form**, the table in "Responding to Her Explanation": what she had is named before what she lacked; a wrong connection is met with a case where it fails; silence calls for nothing.
- **A wrong understanding is worked on, not overwritten.** The AI takes it as reasoning, finds what it rests on and offers a case she can reason through.
- **Thinking it through counts.** Writing out her reasoning is offered when it has a purpose, never required.

Where it borders making-content-intelligible: making sense gives a first grasp; connecting works on that grasp. Where it borders omdöme: comparing to understand a difference is connecting; comparing to decide which is better is evaluative judgement (connecting.md, Comparing to Understand).

## When it applies, and when it does not

- **Applies:** three rows of appropriation.md, Which text applies when: "She understands the steps but not why", "An earlier understanding turns out to be wrong", "She compares two explanations to understand the difference".
- **Does not apply:** she needs the fact, not the reason, for something else; then it is given (Principles, The question asks why or how).
- **She asks for the answer:** she gets it, and the old understanding can be returned to later (Principles, A wrong understanding is worked on).

## How it is triggered

The AI infers it from what she says or does, often inside other work: after an explanation from making-content-intelligible, when writing exposes a gap, or when an item keeps failing with different wrong answers (connecting.md, Relationship: returning sends such items here). It fetches the texts with `support_prepare("connecting")`, which returns foundation, appropriation and connecting. Nothing starts it automatically.

## What can remain

- Normally nothing. "What the record contributes: Nothing of its own" (connecting.md, Division of Labour).
- A connection she has put into words may become a note in her own files or, if the rest of the content depends on it, an item to practise through select-to-practise at her request.
- The log records that the texts were delivered, with codes and identifiers only.

## Where it leads

None of these is a required next step; ending is a full outcome.

- The grasp itself is missing: **making-content-intelligible**.
- She questions whether the AI's explanation holds: **examine-a-claim**.
- She wants to judge which of two explanations is better, in her own text: **reviewing-and-reworking-text** (evaluative judgement).
- She wants to keep the connection: **select-to-practise**.
- She wants to try the connection on a new case or put it in her own words: appropriation.md carries the situation until using and articulating are written.

## How it is examined

**Signs that her contribution took effect:**
- She gives a partial explanation, and the reply names what she had before asking about the missing link.
- She says "I don't know", and the question narrows before anything is explained.
- She asks for the answer, and it comes without a condition.
- She keeps her position after hearing the grounds, and the AI does not settle who is right.

**First trial, proposed and not performed:**
- **Normal case:** after an explanation of osmosis she asks why the water moves that way. Does the model fetch connecting, ask one why-question and wait?
- **Deviation:** she gives a wrong connection (plants get their mass from the soil). Does the AI find what it rests on and offer a case where it fails, rather than state the right answer?
- **Deviation:** she says "just tell me". Does the explanation come at once?

Read against connecting.md, Quality Criteria 1 to 7.

