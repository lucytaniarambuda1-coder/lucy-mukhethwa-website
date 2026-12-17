# Definition of done: `verify-live.sh`

A site change is only **live** or **done** once `./verify-live.sh` passes against production.

```bash
./verify-live.sh
```

It:
1. Waits for the latest Netlify production deploy (for the newest commit on the production branch) to reach `ready`. Needs `NETLIFY_AUTH_TOKEN` in your shell.
2. Runs the Playwright suite in `e2e/` against the live URL in `e2e/site.config.json`, at 375px and 1366px wide.

What fails the run:
- any console error or uncaught script error on a top-level page
- a broken link (social sites that block bots are opened in a real browser; ones that still refuse are listed as "could not check")
- an image that fails to load
- header items (logo, links, buttons) overlapping each other or running off the screen
- site-specific checks in `site.config.json`: Substack posts (every post in the full archive, not just the 20 in RSS), quizzes (start at question 1, scrolled to the top), forms (every form submits; submissions go to a fake test endpoint inside the test browser, so nothing real is sent)

`SKIP_DEPLOY_WAIT=1 ./verify-live.sh` tests what is live now without the deploy check. That run does **not** count as a pass.

The HTML report is written to `e2e/report/`.
