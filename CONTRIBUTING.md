# Contributing to the Realtime API Agents Demo

We welcome reports from people setting up, running, or adapting the demo.
Trying a scenario locally counts, including the offline examples.

**Report suspected security vulnerabilities privately** by following
[SECURITY.md](SECURITY.md). Keep the details out of public issues.

## Report a bug

Search [existing issues](https://github.com/openai/openai-realtime-agents/issues?q=is%3Aissue)
first. If you find a match, add any new details there. Otherwise, use the
[bug report form](https://github.com/openai/openai-realtime-agents/issues/new?template=bug_report.yml).

Start with what happened **before you began debugging**.

- What were you trying to do, and how did you first notice the problem?
- What did you expect, what happened instead, and how did that affect your task?
- What are the shortest steps we can try? Include the scenario, relevant settings,
  and the commit you used if you know it. For intermittent problems, say how
  often you saw them.

Use made-up data in examples. Remove API keys, client secrets, session tokens,
private audio, transcripts, and sensitive tool inputs or outputs before posting.

### Example report

> I was typing in Japanese in Chat supervisor. I pressed Enter to confirm a
> character, but the demo sent my unfinished message. The agent started
> answering before I could finish my question.
>
> To reproduce, select Japanese input, type a few characters in the message
> box, and press Enter while the input method still shows suggestions.

## What we review

AI tools can help you investigate a problem or write a report. Review the
report yourself and describe what you personally observed. A mock or a failing
test can help reproduce a problem once you've explained how you encountered it.

Please don't submit unsolicited code audits, findings based solely on automated
or AI-driven scans, or hypothetical edge cases you haven't encountered using the demo.
Maintainers may close these reports without investigation or further comment.
Repeatedly ignoring these guidelines may lead to restrictions on participation.

## Feature requests and pull requests

This demo focuses on patterns for building voice agents. When you
[suggest a feature](https://github.com/openai/openai-realtime-agents/issues/new?template=feature_request.yml),
tell us what you're building and what you wish the demo showed.

Only repository collaborators can open pull requests. You can help most by
describing the problem. There's no need to prepare a patch.
