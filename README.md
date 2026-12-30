# Viva

**You built it. Can you defend it?**

Paste a public GitHub repo. Viva reads the source, finds the places where the code makes a
promise — a transaction boundary, a retry, a lock, a swallowed exception, a query in a loop, a
missing test — and asks you the question an interviewer would ask from that exact line. You answer
out loud. It scores the answer and shows you the parts of your own system you could not defend.

Live: https://dakshkhungla.github.io/viva/

## How it works

1. **Ingest** (`js/analyze.js`) — GitHub REST API for the repo metadata and tree, then
   `raw.githubusercontent.com` for the source of up to 42 ranked files. Public repos only, no
   token, no server.
2. **Detect** (`js/questions.js`) — a deterministic static analyser. Each detector matches a real
   pattern in your code and carries the question, the rubric of points a strong answer makes, and
   the model answer. No model call, so it cannot hallucinate a question about code that is not
   there.
3. **Ask** (`js/app.js`) — one question at a time, anchored to the file and line. Answers are
   spoken through the browser's speech recognition where it exists, and typed where it does not.
4. **Score** (`js/score.js`) — checks which rubric points the answer actually made, quotes the
   sentence where it went thin, names the points that were never made, and flags filler.

Everything runs in the browser. Nothing you type or say is uploaded anywhere.

## Detectors

`transactions`, `self-invoked @Transactional`, `retries`, `idempotency`, `broker/outbox writes`,
`locks and shared state`, `swallowed exceptions`, `unbounded outbound calls`, `N+1 queries`,
`assembled SQL`, `long methods`, `unfinished notes`, `hardcoded credentials`, `caches`, `tests`.

## Limits

- Public GitHub repos only, and GitHub's anonymous rate limit (60 requests/hour per IP) applies.
- The analysis is pattern-based, not a compiler: it can miss a problem and, rarely, point at a
  line that is fine. The question is still answerable; the anchor is the thing to check.
- Scoring is a rubric check over the transcript, not a judge of correctness. It tells you what you
  did not say. It cannot tell you that what you said was wrong.
- Speech recognition is Chrome/Edge/Safari. Firefox users type, and everything else works.

## Run it

Any static host. It is three HTML/CSS/JS files with no build step:

```bash
python3 -m http.server 8000
```
