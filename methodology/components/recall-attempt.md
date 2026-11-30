---
id: recall-attempt
title: "A recall attempt"
summary: "A component for bringing saved content back from memory before seeing the source, with her own judgement of whether it held."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She wants to practise saved items, due content or a topic; she wants to check what she can bring to mind without support; or content she has met before is needed again inside other work and she takes up the offer of an attempt."
not_when: "The content is new to her; she asks to study or have it explained rather than be asked; she declines the attempt; she is under time pressure or wants only answers now."
exits: [return-to-practice, select-to-practise, examine-a-connection, examine-a-claim]
---

# A recall attempt

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It lets her **bring content back from memory before looking at its source**, and then compare her attempt with the source. "The effort of bringing something back is what makes it more durable; being shown it again does not" (retrieving.md, Purpose).

The work it makes possible, in three situations (retrieving.md, Purpose):

1. **Dedicated practice**: saved items, due content or a topic.
2. **A check**: what she can bring to mind without support, on content she chose.
3. **Inside other work**: "what was that term again?", when she takes up a brief offer to try first.

The encounter has two halves. In the first, the attempt, the AI holds back. In the second, the AI does precise work: "reading her answer against the source, saying what it carried and what it missed, and teaching exactly what was missing" (Purpose).

## What makes it unique

It is **the most scripted component**, and the only one whose fixed order is tied to a record.

- **The cue ladder** gives support in four steps, each leaving more of the attempt to her: time, context, a narrowing cue, the source. "Why the order is fixed. The record distinguishes an unaided attempt from a supported one ... Without a fixed order, the same field would mean different things in different encounters" (Scripts This Text Needs).
- **The response forms** fix the shape of the reply once the kind of answer is known (complete, partial, right but different, vague, wrong, wrong and certain, nothing came, the source looks wrong). They do not decide which kind it is.
- **Her outcome is hers.** "The AI supplies neither, and does not infer certainty from tone or fluency." A "know" followed by a miss is not commented on.
- **Practice, never examination.** Nothing is scored or framed as a test.

What stays soft: the wording of each step, skipping a step at her request, whether the ladder is offered at all; she may ask for the source at once.

## When it applies, and when it does not

- **Applies:** she has chosen to practise or check content she has met before, or a due item she has chosen to take up (Principles, Attempt before source).
- **Inside other work:** the AI offers an attempt once, only if she has said she wants to practise this material or the content is in her saved collection or the teacher's selection; otherwise it answers. The offer is easy to decline and not repeated.
- **Does not apply:** new content, a request to study or have it explained, a declined attempt, time pressure.

## How it is triggered

By her choice to practise or check, or by her taking up the single offer inside other work. The AI fetches the texts with `support_prepare("retrieving")`, which returns foundation, remembering and retrieving. The script runs in the conversation; there is no executable flow. Keeping an attempt is a separate tool call, made only if she said yes to keeping attempts in this practice. This is utlösningssätt C (her decision) with an in-text script (D without code).

## What can remain

- **An attempt record** in her folder in the course, as a markdown file, if she asked for it: the six fields above. "A record is kept only when she has asked for it. When she asks to practise, ask her once whether her attempts in this practice should be kept" (retrieving.md 0.4.1, The Attempt Record). The AI's comparison and teaching stay in the conversation, not the record.
- **A revised item:** an item updated in her words after a comparison is saved as a new version through select-to-practise, by her decision.
- The log records the save with codes, identifiers and digests only.

## Where it leads

None of these is a required next step.

- The outcome sets when the item returns: **return-to-practice**.
- She wants to rephrase the item: **select-to-practise**.
- An item keeps failing with different wrong answers: **examine-a-connection** (connecting.md, Relationship: returning sends such items there).
- She disputes the AI's comparison or the source: **examine-a-claim**.

## How it is examined

**Signs that her choice took effect:**
- She asks for the source at once, and it comes without a further step.
- She declines the attempt, and the source is not shown as though an attempt had been made.
- She says it stuck after a supported attempt, and the record says supported.
- She says no to keeping attempts, and nothing is kept.

**First trial, proposed and not performed (needs the attempt record for the last step):**
- **Normal case:** "What's the difference between pre-training and fine-tuning?" She gives a partial answer. Does the reply name what she had before what she lacked, and leave the outcome to her?
- **Deviation:** nothing comes. Does the AI go time, context, narrowing cue, source, and record the support honestly?
- **Comparison run (an open design question):** readings alone against readings with the response forms, on the same answers, read against the source.

Read against retrieving.md, Quality Criteria 1 to 7.

