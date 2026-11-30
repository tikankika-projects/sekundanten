# Contributing

This is the public repository for Sekundanten, a prototype. To report a problem, open an issue in this repository without learner data. Discuss proposed changes in a repository issue and keep each contribution focused on a bounded software concern. For a vulnerability, use the repository’s private vulnerability reporting (**Security → Report a vulnerability**), as described in [the security guide](SECURITY.md); never use a public issue.

Use British English for development prose and identifiers. Keep the server responsible for delivery, validation and bounded operations. Learner choices belong in the conversation; do not introduce additional code gates for them.

The maintainer runs the project. Method texts in `methodology/` belong to their author. Code contributors must never edit them, their versions or their declared hashes to make a software change pass. Report a method concern to the maintainer through the repository. A source correction and its delivery declaration require review together; the existence of a file does not authorise delivery.

## Data protection

Never include real learner or teacher data in issues, tests or examples. All examples and test fixtures must be fabricated, following [the examples policy](EXAMPLES_POLICY.md). Keep learner material, diagnostic logs, local configuration and credentials out of Git.

## Before submitting a pull request

- Run `npm run check` and describe the result and any skipped tests.
- Check changed files and commit messages for personal data and British English before you commit.
- Explain the problem, resulting behaviour and relevant limitations in the pull request.

Pull requests are not merged on GitHub. The maintainer applies accepted changes in the project's own working copy, credits the contributor and closes the pull request with the version that includes the change.

Every change needs independent review. Passing automated checks does not replace that review or establish educational usefulness. The teacher and pupil are responsible for the data they use. Building the software does not register it with an AI client.

## Licence

By submitting a contribution to this repository you agree that it is licensed under the same licence as this repository (PolyForm Noncommercial 1.0.0).
