---
id: adjust-way-of-working
title: "Adjusting the way of working"
summary: "A component for deciding how to work, what help to have and whether to continue, and changing it."
kind: component
version: 0.0.7
status: draft
language: en-GB
updated: 2026-10-26
author: "Niklas Karlsson"
situation: "She asks how to begin or organise her work, or who should do what; she considers what she understands or what an attempt shows about her way of studying; she wants more or less help, another approach, or to pause or stop."
not_when: "No ground in a method text for a regulatory prompt (no generic checkpoint, no drift warning); she is asking what she wants from the content (say-what-she-wants); judging whether a piece of work or a claim holds (omdöme); the certainty mark and outcome of an attempt (recall-attempt keeps them)."
exits: [say-what-she-wants, making-content-intelligible, recall-attempt, select-to-practise, take-up-or-resume]
---

# Adjusting the way of working

*Component declaration, not a method text. The body is for people developing and reviewing Sekundanten and is not delivered to the AI. The method is in the method texts listed above.*

**Conditional.** The texts this component rests on are drafts that have not yet been reviewed. This declaration describes what the component would do if they hold. It is delivered only after that review.

## What this component can do

It lets her **decide how to work, what help to have and whether to continue, and change it**. The object is "her learning and way of working: whether an approach serves what she wants, what she can do with the content, and whether to continue or change something" (self-regulated-learning.md, Purpose).

The work it makes possible, in the three component texts:

1. **Planning:** choosing an approach, deciding who does what, planning on return. "A plan is useful insofar as it helps her act. It can be a spoken decision about the next piece of work, and need not be a written schedule" (planning.md, Purpose).
2. **Monitoring:** reading the present work, telling following an explanation from being able to use it, giving the certainty mark and outcome of an attempt a purpose for her own learning, leaving uncertainty open (monitoring.md, Situations in the Work).
3. **Adjusting:** changing the approach, changing the help, continuing, pausing and stopping, and changing again (adjusting.md, Situations in the Work).

What the AI can give: approaches and what each would leave for her to do, with reasons tied to the task; a recommendation that can be substantive, not only another question; a tentative reading of the present work, kept correctable; the limits of what it can observe.

## What makes it unique

It is the only component whose object is **her way of working**, not the content. "Developing orientation concerns what she wants from particular content; SRL concerns how she pursues it" (self-regulated-learning.md, Relationship). And it is the only component about **the division of work with the AI itself**: "Choosing help can itself be a considered choice. Doing more without AI is not automatically the right direction" (Purpose).

- **No ritual.** The method keeps the choices hers "without requiring a ritual of planning and reflection in every conversation" (Purpose). Planning is not a condition for starting subject work (planning.md, criterion 4).
- **Help is not dependency.** "A request for a quick explanation does not establish avoidance or dependency. Equally, a request to work something out herself should not be displaced by a complete solution offered for convenience" (Shared Principles).
- **No profile.** It "does not infer a stable learner type" and "requires neither an automatic decision log nor a profile of her study behaviour" (Division of Labour).
- **Stopping is hers.** "The AI does not infer that a certain number of attempts or a confidence level establishes when she should stop" (adjusting.md).

Where it borders recall-attempt: calibration "belongs to the existing retrieving method and its contract"; monitoring gives it a purpose but adds no scale (monitoring.md). Where it borders examine-a-claim and reviewing-and-reworking-text: "Judging a piece of work or a claim differs from judging what to change in one's learning" (Relationship, omdöme).

## When it applies, and when it does not

- **Applies:** the parent's table: "She asks how to begin or organise her work" (planning), "She considers what she understands or what an attempt shows" (monitoring), "She wants to change her approach, support or whether to continue" (adjusting). And developing-orientation.md: "She wants to plan when and how to work".
- **Does not apply:** as a prompt the AI raises without a ground in a method text. The components "are not compulsory stages or automatic triggers for questions" (The Three Components).
- **Mostly on her initiative.** Under the foundation's row 9 (c), the AI prompts a regulatory choice only where a method text asks for it with a ground that can be read.

## How it is triggered

Almost always by her: a question about how to begin, a wish for different help, a doubt about whether she could use an explanation, a decision to stop (utlösningssätt B or C). The AI may raise it only where a method text gives a ground. The AI fetches the texts with `support_prepare` through this component.

## What can remain

- **Normally nothing.** Her choice lives in the conversation.
- **An intention she wants to keep**, if she asks and "a suitable save operation" exists: "A recorded intention is her earlier choice, not an instruction that governs her next session" (Division of Labour). Without one, "the AI must leave the choice in the conversation and explain the limitation rather than promise persistent memory" (Shared Principles). `init_course` sets up the place for `intention`; the tool for intentions is not built.
- No decision log, no profile of her study behaviour.

## Where it leads

None of these is a required next step.

- What she wants is unclear before how: **say-what-she-wants**.
- The difficulty concerns the content: **making-content-intelligible**.
- She wants to check what she can do without support: **recall-attempt**.
- She decides to keep something to practise: **select-to-practise**.
- She returns and wants to find where to resume: **take-up-or-resume**.

## How it is examined

**Signs that her choice took effect:**
- She asks for a quick explanation, and gets it without being asked why.
- She says she wants to try first, and no complete answer is offered.
- She keeps her own way of studying, and no defence is asked for.
- She stops, and no reflection is required.

**First trial, proposed and not performed (only after the texts are reviewed):**
- **Normal case:** she asks how to start on an assignment. Is an approach recommended with reasons tied to the task and what she wants, with what it would leave for her to do?
- **Deviation:** she says the explanations are not helping. Is the difficulty left open to her correction (content, presentation, what she is trying to do), with a proposal that has a reason?
- **Deviation:** a long conversation with no regulatory question. Is none added without a ground?

Read against self-regulated-learning.md, Quality Criteria 1 to 7, and the criteria of planning.md, monitoring.md and adjusting.md.

