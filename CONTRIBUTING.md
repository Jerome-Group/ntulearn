# Contributing

This is the Jerome Group default. It describes the contribution flow across repositories.
Repository-specific notes appear at the end.

## Before you write code

**External contributors open an issue before implementing a new proposal.**
Use the issue to agree on the change. Issues are optional for authorized
engineering.

When opening an issue, use the **Bug** form for behavior you can reproduce and
a task issue to propose a concrete change. Use the repository's decision
process for open questions about direction.

Repositories using the shared triage labels move an issue from `needs-triage` to one of the following states.

| Label | What it means |
|-------|---------------|
| `needs-triage` | Waiting to be evaluated. Every issue starts here. |
| `needs-info` | Answered questions will move it forward; it is parked until you reply. |
| `ready-for-agent` | Fully specified. An AI agent may pick this up and finish it unattended. |
| `ready-for-human` | Specified, but needs a person — credentials, judgement, or a manual check. |
| `wontfix` | Deliberately not doing this. The comment says why. |

If an issue exists, check its thread to see whether someone is working on it.

## Sending a change

Work from a fork unless you have push access. Branch from the default branch and follow any
repository-specific naming convention.

**Submit a change by opening its pull request.** Push the branch, open the PR and respond
to review. The repository's maintainers decide when it is ready to merge.

The pull request shows the target repository's required approvals and checks.

- **A pull request is required.** Nobody pushes to it directly.
- **Pass the required checks if the repository has configured them.** The
  checks that apply to this change are visible on its pull request.
- **Merges are squashes, and history is linear.** Your branch does not need to be tidy; it needs
  to be one coherent change. If it is two changes, send two pull requests.
- **Every review comment must be resolved before merge**, including your own.

Keep the change small and describe *why* in the PR body. If it closes an
issue, link it with `Closes #123`.

## Disclosing AI assistance

Every commit **you write**, and your pull-request body, ends with attribution trailers as its
**last, contiguous** lines:

```
Assisted-by: <the exact model that helped>
Co-authored-by: <bare name> <verified address>
```

`Assisted-by:` names the model — `Claude Opus 4.8`, `GPT-5-Codex` — with an effort suffix only
when one was explicitly set. `Co-authored-by:` is added **only** for a model whose vendor address
is known to be real: Claude (`noreply@anthropic.com`), Codex (`noreply@openai.com`), Copilot
(`198982749+Copilot@users.noreply.github.com`). Anything else gets `Assisted-by:` alone, because
a guessed address credits a stranger.

Wrote it yourself? Then it is `Assisted-by: none`, and no second trailer. **Every** commit says who
helped, including the ones where the answer is nobody — because a rule where silence sometimes
means "a human wrote this" and sometimes means "somebody forgot" discloses nothing either time. It costs a word, and it is the only word this rule has ever asked you to invent.

**The attribution rule covers commits you write.** GitHub generates its own squash and
branch-update commits. Include attribution in the PR body and each commit you author.

## What gets a change rejected

Run the target repository's formatting and lint checks where configured.
A change can be rejected when it exceeds its agreed scope, uses a comment
to explain what a name could convey, or leaves the repository's feature map
describing behavior that no longer exists.

## Conduct and security

Behaviour is governed by our Code of Conduct — conduct@jeromegroup.org. Vulnerabilities go to
security@jeromegroup.org and never into a public issue. Read the [Code of Conduct](CODE_OF_CONDUCT.md) and
[security policy](SECURITY.md) for the reporting routes.

Never commit a credential. A check that detects one after a push cannot revoke it. By then it may
have reached GitHub's servers, logs, or clones. A force-push only removes it from the branch.

If a credential was exposed, act in this order: **rotate or revoke the credential**, then take
it out of the code, then rewrite the branch. The first step is the fix and the other two are
tidying up. For a non-secret fixture or example, verify that it grants no access before using the
repository's scanner exception process.

## Repository-specific instructions

<!-- repository-specific:start -->
For importer changes, follow [import safety](docs/import-safety.md).
Use synthetic configuration and destinations with the
[offline verification driver](.agents/skills/verify/SKILL.md). Keep student
content and identifiers out of issues, PRs, and test evidence.
<!-- repository-specific:end -->
