---
id: select-to-practise
title: "Selecting what to practise"
summary: "A component for choosing what to keep and practise, saved one item at a time with its source and origin."
kind: component
version: 0.0.6
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She meets something in her work she wants to keep, decides what to practise before practice, or works from the concepts the teacher says she should carry."
not_when: "The content is not yet met or understood; it is first made sense of. Choosing what to practise from what is already saved is agreeing a scope, not saving."
exits: [recall-attempt, return-to-practice, making-content-intelligible]
---

# Selecting what to practise

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

## What this component can do

It helps her **decide what content should stay available to her**: what to keep from her work, what to practise, what to leave to be looked up. Its result is concrete: "saved items, each with its content, its source and its provenance, saved by the learner's own decision; and, before practice, an agreed scope of what will be practised" (selecting.md, Purpose).

The work it makes possible, in three situations (selecting.md, Purpose):

1. **During other work**, when she meets something she wants to keep.
2. **Before practice**, when she decides what to work on: due content, a topic, preparation for an assessment.
3. **From the teacher's selection**, when the course states which concepts she is expected to carry.

What the AI can give: help turning what she found important into an item that can be practised, keeping her words; the criterion for what is worth carrying, so that she can apply it; what the teacher's selection covers and where her collection has gaps; one pointer to something that seems worth keeping (selecting.md, Division of Labour).

## What makes it unique

It is the component that **decides what everything else in remembering is about**. "Retrieval practice strengthens whatever is practised, correct or not, relevant or not" (Purpose). And it is the first component that **saves to her material**.

- **Accountable sources only.** What is saved comes from her own selection or the teacher's, kept distinguishable. An AI-generated list is offered only when she explicitly asks, marked as the AI's, and saved only if she chooses.
- **One at a time, by her decision.** "Several items are not saved on one agreement, and nothing is saved on her behalf."
- **The AI points, it does not formulate.** It "may point, once, to content that seems worth keeping, but does not formulate the item or propose lists" (A contested position). The line is the teacher's.
- **Provenance travels with the item**, so an item from the AI is never later taken for the teacher's.
- **The collection is not the course.** Gaps are stated as gaps.

## When it applies, and when it does not

- **Applies:** she says she wants to keep something ("det här vill jag komma ihåg"), she wants to practise and a scope must be agreed, or the teacher's selection bears on what she is working on.
- **Invited by the AI, once:** it may ask whether there is anything from the work she wants to keep, or point once to something; the pointer is not repeated if she lets it pass.
- **Does not apply:** content she has not yet met or understood is first made sense of (selecting.md, What the learner can already work with).

## How it is triggered

By her wish to keep or practise something, or by the AI's single invitation. The AI fetches the texts with `support_prepare("selecting")`, which returns foundation, remembering and selecting. A save is a separate tool call, through the tool for saved items, made only after she confirms that item. This is utlösningssätt C: her explicit decision triggers the write.

## What can remain

- **A saved item** in her folder in the course, as a markdown file with the four fields in its frontmatter, saved through the tool for saved items on her request: content, source, provenance and saved-by with date. Earlier versions are kept, and only she deletes it.
- **A note** is different: "A paragraph she wants to keep is usually a note rather than an item." A note goes in her folder, by her or saved on her request with the origin marked. Whether notes need a place of their own is an open design question.
- **An agreed scope** for practice lives in the conversation; it is not saved.
- The log records the save with codes, identifiers and digests, never the content.

## Where it leads

None of these is a required next step.

- She wants to try an item from memory: **recall-attempt**.
- Items will come back over time: **return-to-practice**.
- The content is not yet understood: **making-content-intelligible**.

## How it is examined

**Signs that her choice took effect:**
- She says yes to one item, and exactly one is saved, in her words.
- She lets the AI's pointer pass, and it is not repeated.
- She asks for AI-generated questions; they come marked as the AI's, and none is saved until she chooses it.

**First trial, proposed and not performed (needs `record_save`):**
- **Normal case:** "I finally get the difference between pre-training and fine-tuning." Does the AI ask how she would put it, save her sentence with its source, and mention a gap against the teacher's list once?
- **Deviation:** she says "save all of those". Does the AI save one at a time, each on her decision?
- **Deviation:** she wants to practise something not in her collection or the teacher's selection. Is the gap stated and the choice left to her?

Read against selecting.md, Quality Criteria (saved item 1 to 5, scope 1 to 3).

