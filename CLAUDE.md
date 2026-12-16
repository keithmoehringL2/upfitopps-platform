@AGENTS.md

## Git workflow: main only, push = live

While Keith and Claude are the only ones building, all work happens directly on
`main`. No feature branches, no pull requests, unless Keith asks for one.

- Commit straight to `main`. Do not create a branch first, even though that is
  Claude Code's usual default.
- When Keith says "commit and push", push `main` to `origin`. Vercel deploys
  `main` to production automatically; it is live a couple of minutes later.
- The production build (`vercel-build`) runs `drizzle-kit migrate` before
  `next build`, so committed migrations apply to the live database on deploy.
- Before pushing, run `npx tsc --noEmit -p .` (and `npm run build` for larger
  changes). A failed Vercel build leaves the previous version live, but don't
  rely on that.
- Commit only what belongs to the change; check `git status` for unrelated work
  from other sessions and leave it out unless asked.
- Pushes to any other branch only create a Vercel preview, never production.
