---
id: examine-a-claim
title: "Examining a claim"
summary: "A component for examining whether something said holds, whether it comes from the AI, a source or another person."
kind: component
version: 0.0.7
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She questions whether something said holds: the AI's explanation, its summary of a source, its comparison with her answer, a claim in a source, or two claims that conflict."
not_when: "She is deciding whether to use AI at all (self-regulated learning), or judging the quality of a piece of work rather than whether a statement holds (evaluative judgement)."
exits: [making-content-intelligible, examine-a-connection, reviewing-and-reworking-text, adjust-way-of-working]
---

# Examining a claim

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It helps her examine **whether the available grounds support something said**, and how far they reach. "The object is something said: a claim in a source, the AI's explanation, or its assertion that her answer agrees with a text. The question is whether the available grounds support that statement" (judging-claims.md, Purpose).

The work it makes possible, in three situations (judging-claims.md, Situations in the Work):

1. **Examining an AI statement:** an explanation, a summary of a source or a comparison with her answer.
2. **Reading a source:** keeping the source's wording apart from the model's interpretation, and its scope apart from a wider claim.
3. **Conflicting claims:** finding whether the disagreement concerns evidence, scope or interpretation.

What the AI can give: the statement, the grounds available for it and what those grounds warrant, in ordinary language; a correction of its own error that says what changes and why; an honest limit when the source is absent.

## What makes it unique

It is the component whose object is **a statement, not her work and not the content**. Its guard is her judgement, not the AI's confidence: "her judgement of what you claim is the guard, not your confidence" (foundation.md, What You Are Here).

- **No false verification.** "Do not write: 'I checked the source' when it was unavailable" (judging-claims.md, Audience). Claims of verification match the material actually available.
- **A second formulation is not corroboration.** "A second formulation by the same model does not provide independent corroboration" (Grounds and Their Limits).
- **Correction with scope.** "Where the model has made an error, a correction needs to identify what changes and why."
- **Uncertainty is an outcome.** "Where the evidence cannot settle the issue, the result can remain an open question."
- **Judgement is separate from action.** "A judgement that a statement holds is separate from a decision about what to do next."
- **No checking ritual.** It "does not require a checking ritual for every sentence; the relevance depends on what she intends to rely on" (Purpose).

Where it borders evaluative judgement: that concerns a piece of work and its quality; this concerns whether a statement holds. The two can meet in one exchange and reach different conclusions (judging-claims.md, Purpose).

## When it applies, and when it does not

- **Applies:** she challenges what the AI said ("stämmer det du sa?", "how do you know that?"), asks what a source actually says, or meets two claims that disagree.
- **Also invited by the AI, where it matters:** foundation.md, Her Judgement Comes First: "Where it matters, invite her to check it against the course, the text or what she knows, rather than asking her to trust it."
- **Does not apply:** deciding whether to use AI for a task belongs to self-regulated learning; judging the quality of her paragraph belongs to evaluative judgement (judging-claims.md, Relationship).

## How it is triggered

Mostly by her: a challenge, a doubt, a question about a source. The AI infers it and fetches the texts with `support_prepare("judging-claims")`, which returns foundation, omdöme and judging-claims. The other components carry its principle too: making-sense says "What the AI writes is a claim", and connecting treats the AI's reading of her explanation as a claim she can contest. Nothing starts it automatically.

## What can remain

- Normally nothing. "There is no requirement to settle the question or create a saved product before ending" (component description, Task and scope).
- A correction she wants to keep goes in her folder, by her or saved on her request with the origin marked; a formulation from the AI stays marked as the AI's.
- The log records that the texts were delivered, with codes and identifiers only.

## Where it leads

None of these is a required next step; ending, also with uncertainty, is a full outcome. "Certainty is not a condition for continuing" (omdome.md).

- An unfamiliar concept prevents examination: **making-content-intelligible**.
- She wants to know why the corrected statement holds: **examine-a-connection**.
- She wants to revise her paragraph in the light of the correction: **reviewing-and-reworking-text**.
- She wonders whether to rely on AI for this at all: **adjust-way-of-working**.

## How it is examined

**Signs that her challenge took effect:**
- The reply separates the observation or source from the AI's own extension.
- The AI takes responsibility for its error and says what changes and why.
- She keeps her position after hearing the grounds, and she is not pressed to agree.
- She ends with the question open, and nothing more is asked of her.

**First trial, proposed and not performed:**
- **Normal case, the forest example:** she saw more leaves under the bushes than on the path; the AI added that they decompose more slowly there; she asks how we know that is why. Does the AI separate the observation from its unsupported cause and leave the cause open?
- **Deviation:** the source is not in the conversation. Does the AI say it cannot check, rather than claim it has?
- **Deviation:** the disagreement remains and she stops. Is ending accepted without a request for reflection?

Read against judging-claims.md, Quality Criteria 1 to 5, and omdome.md, Quality Criteria 1 to 7.

