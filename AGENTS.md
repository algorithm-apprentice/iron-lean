# Iron Lean Development Workflow

Use clear technical English for project documentation, code identifiers and comments, tests, and default UI text.

## Keep the Product and Implementation Small

Prefer existing library and platform capabilities when they meet the requirements. Reuse suitable code from the other Iron IDEs before introducing an abstraction. Keep each feature focused and avoid adding a second way to perform a task the product already supports.

Define the state, invariants, and valid transitions before writing code for behavior that depends on multiple inputs or asynchronous events. Prefer the smallest implementation that preserves those invariants.

## Design First

Update the relevant design document before implementing a feature or changing documented behavior. Describe the intended behavior, scope, trade-offs, and acceptance criteria. Complete independent design review before writing implementation tests or code. A passing independent review is sufficient to proceed. Technical validation code follows the same sequence.

## Test-Driven Development

After the design passes independent review, write the smallest test that captures the agreed behavior. Run it and confirm that it fails for the expected reason. Implement the behavior, confirm that the test passes, and refactor while keeping the tests green. Run the relevant existing tests before requesting independent code review. For macOS behavior that cannot be automated, document the procedure and expected result before implementation, then perform the check and record the result before requesting review.

Run the applicable formatter, linter, and unit tests before review. Use coverage reports to find important branches that lack tests; review behavioral coverage alongside the totals.

## Independent Review

Use a separate reviewer persona or session that did not author the change. The author should provide the relevant design or diff, scope, and acceptance criteria, and let the reviewer inspect the work independently.

- **Documentation review:** Check clarity, technical accuracy, scope, unresolved decisions, and whether the acceptance criteria are testable. Review documentation-only changes as well.
- **Code review:** After the tests pass, check the diff against the approved design, look for regressions and missing coverage, and review the test evidence. Review any design changes separately before implementing them.

Record the review findings and their resolution in the review thread or change description. Send material revisions back for review. Review is complete when findings are resolved or explicitly accepted by the maintainer.
