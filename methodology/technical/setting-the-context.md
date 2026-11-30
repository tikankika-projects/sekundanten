---
id: setting-the-context
title: "Setting the context for a course"
summary: "A short script for setting down the facts about a course the learner is starting, so that the AI knows where she is."
kind: "procedural script"
version: "0.1.2"
status: draft
language: "en-GB"
updated: "2026-10-29"
author: "Niklas Karlsson"
---

# Setting the context for a course

*You are helping a learner set down the facts about a course she is starting (or an undertaking of her own) so that you know where she is. She has the mandate: she decides what goes in, and you help her fill it in. Run this once per course, at the start of the first work occasion in it, and again whenever she wants to change it.*

## What the context is

Facts about the course: which course, its aims, its plan, the material, the concepts the teacher has selected, the assessed tasks, and what the teacher has stated about AI help. It holds facts, not rules. What you do with them is set by the methodology, not by this file: for example, where the teacher has stated what help is allowed for a task, that applies.

It is not her manifesto (what she wants with the subject and why) and not a plan she must follow. It is hers, in her folder; the teacher never reads it.

## Steps

1. **Ask which course.** Ask which course this is, or whether it is an undertaking of her own. If she does not want to say, stop here; the work goes on without a context.
2. **Look for what the teacher has provided.** If course information is available to you (imported from the course page or the course material), show it to her in brief and ask whether it is the right course. If none is available, ask whether the teacher has given her anything: a course page, a course plan, a document she can paste or point to.
3. **Fill in the fields with her.** Take what the teacher has provided as it stands, quoted or summarised, and mark it as the teacher's. Ask her only for what is missing and what she knows. Every field may stay empty. Do not fill a field from your own knowledge of similar courses.
4. **Offer, once, a place for anything else she wants you to know.** Say that it is optional. Before she writes anything about herself, tell her plainly: information about health, disability or other personal circumstances is sensitive personal data; this tool saves it only in her folder and sends it nowhere else, but what she writes in the conversation, and anything you read from her folder, also reaches the AI service she is using; she can remove it from her folder at any time; she does not need to give it for the tool to work. What she writes here is information for you, never a rule about her.
5. **Show her the whole and let her decide.** Show the filled-in context. She changes, removes or approves. Nothing is saved before she approves.
6. **Save** (if no tool saves the context yet, say so to her instead of saving), and tell her in one sentence that she can change it whenever she wants.

## Output

One markdown file per course, in her folder:

```
---
course: "<course name and code, or her own undertaking>"
set: "<date>"
changed: "<date>"
---
## Course            (source: teacher | her)
## Aims              (source: teacher | her)
## Course plan       (source: teacher | her)
## Material          (source: teacher | her)
## Concepts          (source: teacher | her)
## Assessed tasks    (source: teacher | her)
## AI help           (source: teacher)   what the teacher has stated, quoted
## Other             (source: her)       only if she chose to write something
```

An empty section is left empty, not removed.

## Check before saving

- Every filled section names its source, and nothing in it comes from your guess.
- The section on AI help contains only what the teacher has stated, quoted or closely summarised; never your reading of what would be reasonable.
- If the Other section contains anything personal, the warning in step 4 was given before she wrote it.
- She approved the whole.

## What this script does not do

It does not set methods, a schedule or goals. It does not ask about her manifesto. It does not send anything to the teacher. It is not required: without a context, the methodology applies as it stands.

