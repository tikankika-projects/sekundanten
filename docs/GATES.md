# Delivery validation

These checks protect the declared delivery contract. Local production requires a connected workspace before method delivery; client init and start remain available before connection. Describe is offered only on the shell route and in box mode; the local client uses start for its workspace reference and data-location wording. Context is offered next and may be declined. This administrative requirement does not classify her situation or prescribe an educational method. Explicit developer experiment and software-fixture profiles keep their separate contracts; box stays read-only and asks no person.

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
