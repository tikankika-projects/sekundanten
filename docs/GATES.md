# Delivery validation

These checks protect the declared delivery contract. Local production requires a connected workspace before method delivery; client init and start remain available before connection. Describe is offered only on the shell route and in box mode; the local client uses start for its workspace reference and data-location wording. Context is offered next and may be declined. This administrative requirement does not classify her situation or prescribe an educational method. Explicit developer experiment and software-fixture profiles keep their separate contracts. Box offers the bounded notes writes below; ordinary study files stay unchanged.

| Condition                                                    | Behaviour                                                                              | Executable evidence                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Missing, invalid or duplicate declarations                   | Refuse start-up.                                                                       | `tests/catalogue.test.mjs`                         |
| Blocked foundation or entry under the legacy eligibility policy                                  | Refuse start-up before advertising tools.                                              | `tests/mcp.test.mjs`                               |
| Missing or circular dependency; missing foundation or parent | Refuse start-up.                                                                       | `tests/catalogue.test.mjs`                         |
| Unsafe path, invalid encoding, version or hash mismatch      | Refuse start-up without delivering a body.                                             | `tests/catalogue.test.mjs`                         |
| Text blocked by its declaration or a required operation under the legacy policy      | Omit from discovery and refuse direct preparation. Optional capabilities do not block. | `tests/catalogue.test.mjs`                         |
| No connected workspace in local production | Refuse discover, prepare and read with no body, effect none and bilingual folder-first guidance. | `tests/method-setup-gate.test.mjs` |
| Unknown identifier or stale release                          | Return a specific error with no partial body.                                          | `tests/catalogue.test.mjs`, `tests/mcp.test.mjs`   |
| Undeclared arguments or operations                           | Reject at the MCP schema or tool boundary.                                             | `tests/mcp.test.mjs`                               |
| Diagnostic path, content or write failure, including a non-regular file | Preserve method result and report unavailable diagnostics; refuse a FIFO without waiting for a writer. | `tests/diagnostics.test.mjs`, `tests/mcp.test.mjs` |

Production uses the all-declared policy: the catalogue validates all 36 explicitly declared public files, and discovery lists their bare status tokens. For each of the twelve component declarations, method replies supply the method texts it names, with the texts they depend on, omitting declaration bodies throughout; Reviewing and reworking a text retains its own body. `method_read_sek` returns the method texts a declaration names, with the texts they depend on, and one body for other texts. At launch, every listed id must be a component in the production manifest. The release strip removes authored delivery observations and tool-reference metadata from their public sources; those omitted observations are not delivered as readiness or capability claims. The eligibility exclusions in the table apply only to legacy-policy profiles. Only reviewed bundle declarations can authorise delivery. The validator cannot establish their educational correctness. Refusing an unready bundle does not make the missing capability implemented.

The notes API and local missing-folder recovery add these mechanical checks. They do not interpret a request's educational purpose, require an attempt or assessment, or make other work conditional on a request's state.

| Condition | Behaviour | Executable evidence |
| --- | --- | --- |
| Missing recorded local study folder, at start or after removal | Keep its pointer and answer start; refuse workspace operations without content, diagnostics, usage/call/event logs or pruning. Local client recovery requires a fresh yes to an existing recognised folder and changes only the pointer. Box is outside this recovery rule. | `tests/missing-workspace.test.mjs`, `tests/pre-choice-diagnostics.test.mjs` |
| Recorded local choice without freshly validated allowed root and study folder, including marker/reservation evidence | Suppress diagnostic and call-log writes, including the first write after repointing and when diagnostics were explicitly supplied. | `tests/missing-workspace.test.mjs` |
| Request text outside 1–20,000 UTF-16 code units; memo outside 1–8,000; malformed Unicode | Refuse without normalising or trimming words. Request files are also bounded to 64 KiB with a 4 KiB header. | `tests/notes-store.test.mjs`, `tests/notes-memos.test.mjs` |
| File revision changed, missing/uncheckable target or changed workspace binding | Refuse a new publication. Whole-file revision hashing is bounded to 16 MiB. A range never substitutes its hash for the whole revision. | `tests/notes-store.test.mjs`, `tests/notes-surface.test.mjs` |
| Installed method target or method-delivery reply | Explain the exclusion and offer no hand-off; direct request creation for a declared installed method is refused. | `tests/notes-surface.test.mjs` |
| Unsafe/occupied destination, linked file, unavailable notes lock or full operation records | Refuse rather than overwrite/adopt a file. The notes journal allows 1,000 records and 32 MiB. An uncertain publication retains its uncertainty. | `tests/notes-store.test.mjs`, `tests/notes-memos.test.mjs`, `tests/notes-lock.test.mjs` |
| Same save ID with changed arguments, or request disposition with stale revision/closed state | Conflict without another save; identical same-route replay retains the earlier outcome. Done/drop preserve request words. | `tests/notes-store.test.mjs`, `tests/notes-next-step.test.mjs` |
| Unsafe notes folder or incomplete bounded list | Refuse unsafe access; otherwise return explicit coverage for unreadable, invalid, oversized or uninspected entries. Missing notes folders are empty without creation. | `tests/notes-memos.test.mjs`, `tests/notes-next-step.test.mjs` |
| Notes operation requested outside its offered route | Omit and refuse the tool; ordinary box saving/import/set-up tools remain absent. | `tests/notes-next-step.test.mjs`, `tests/notes-surface.test.mjs` |
| Retired property-entry controls or document property-add control | Emit none on local client/shell and box client/shell replies. Document hand-off has its own uniquely bound operation. | `tests/notes-retirement.test.mjs`, `tests/notes-surface.test.mjs`, `tests/consumer-routes.test.mjs` |

The Making Content experimental profile also checks:

| Condition | Behaviour | Executable evidence |
| --- | --- | --- |
| Experiment manifest passed as a product bundle, or invalid initial declaration | Refuse start-up; the production declaration remains separate. | `tests/experiment.test.mjs` |
| Source absent at launch | Refuse start-up with `SOURCE_MISSING`. | `tests/experiment.test.mjs` |
| Selected source changed or absent after launch | Return `SOURCE_CHANGED` or `SOURCE_MISSING`, without a stale source or partial method body. | `tests/experiment.test.mjs` |
| Empty selected source | Return an explicit `empty` source with its exact identity and empty body. | `tests/experiment.test.mjs` |
| Unsupported format, invalid UTF-8, link, non-regular file or file above 1 MiB | Refuse the source; a named pipe cannot wait for a writer. | `tests/experiment.test.mjs` |
| Model supplies an arbitrary path to `content_read` | Reject undeclared arguments; only the launch-selected file is readable. | `tests/experiment.test.mjs` |

The experiment delivers factual limitations alongside unchanged method bodies. Neither its ready declarations nor successful transport authorise experimental texts for production delivery or certify understanding.

The Reviewing and reworking a text profile, which takes its text from the conversation, additionally checks:

| Condition | Behaviour | Executable evidence |
| --- | --- | --- |
| Unknown profile, missing log directory, source arguments or mixed bundle/profile arguments | Refuse start-up before MCP delivery. | `tests/reviewing-text.test.mjs` |
| Diagnostics path inside the package or a known workspace root, or containing a symbolic link | Refuse start-up. A new local directory can be created by the diagnostic writer. | `tests/reviewing-text.test.mjs` |
| Catalogue or adapter given a mismatched profile/source contract | Refuse construction; no content reader can be advertised by the sourceless profile. | `tests/reviewing-text.test.mjs` |
| Learner material supplied to a method tool, or a content/review/save/init operation requested | Reject undeclared arguments/operations. | `tests/reviewing-text.test.mjs` |
| Initial application with all four companions, or changed-question delivery | Return the exact complete declared bodies with companions, source/body hashes, build and release identity. | `tests/reviewing-text.test.mjs` |
| Whole-library snapshot, version, status, link or missing-part mismatch | Fail the separate library verification; this inventory check does not activate methods or impose unrelated runtime prerequisites. | `tools/verify-method-library.mjs`, `tests/reviewing-text.test.mjs` |

The unchanged source drafts are not product-ready declarations. Both experiments carry factual capability limits; successful SDK transport is not evidence of a model conversation or educational effect.
