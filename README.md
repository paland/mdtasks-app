# mdtasks

A small task app that stores tasks as markdown in a GitHub repo. Works on desktop and mobile as an installable web app (PWA), offline included.

    - [ ] Pay rent 🔁 every month on the 1st 📅 2026-12-01
    - [x] Pay rent 🔁 every month on the 1st 📅 2026-12-01 ✅ 2026-12-18

Fields: 🔁 repeat, ➕ created, 🛫 start, ⏳ scheduled, 📅 due, ✅ done, ❌ cancelled.
This is the Obsidian Tasks line format, so the same file still opens in Obsidian if you ever want it to.

## Repeat rules

Add `when done` to count from the day you complete the task instead of the due date.

every day, every N days, every week, every N weeks, every month, every N months, every year,
every weekday, every monday, wednesday, every 2 weeks on friday,
every month on the 15th, every month on the last

Plain `every month` clamps (Jan 31, Feb 28, Mar 28). Use `on the 31st` or `on the last` to avoid drift.

## Setup

You need two GitHub repos:

1. **Tasks repo (private).** Create it with a `tasks.md` file, or let the app create the file on first save.
2. **App repo.** Push this project to it. GitHub Pages on a private repo needs a paid plan, so either make
   this repo public (it holds no secrets) or host `dist/` on Cloudflare Pages or Netlify instead.
   Then enable Settings > Pages > Source: GitHub Actions. The included workflow builds and deploys on every push to `main`.

Create a token: GitHub > Settings > Developer settings > Fine-grained tokens. Select only the tasks repo,
permission **Contents: Read and write**. Open the app, tap the gear, enter owner, repo and token.
On a phone, use Share > Add to Home Screen (iOS) or Install app (Android).

The token is stored in the browser only. Every change is a commit in the tasks repo.

## Develop

    npm install
    npm test          # library, sync engine and GitHub client tests
    npm run typecheck
    npm run dev       # builds to dist/ and serves http://localhost:8080
                      # (PAGES_CACHE=1 adds GitHub Pages' 10-minute cache header to test update behaviour)

## Archiving and versions

Settings > Archive moves completed tasks (all, or only those completed more than 7 or 30 days ago) out of the task file
into an archive file, `tasks-archive.md` by default (configurable), grouped under an "Archived <date>" heading.
The archive is written first and de-duplicated, so a failed run is safe to repeat.

The bottom of the settings screen shows the build: the commit that was deployed and the build date. Compare it with
the latest commit on `main` to confirm you have the newest version (reload twice after a deploy).

## How sync works

Edits are saved locally first and queued as operations (add, complete, edit, delete). The queue is replayed
against the latest file on GitHub and written with the file's SHA, so a concurrent change from another device
is detected, the file is re-read, and the operations are re-applied. Changes made offline are sent when you
reconnect. If a task was changed elsewhere so an operation no longer applies, it is skipped and you get a notice.

## Layout

    src/        parser, serializer, recurrence, completion (no dependencies)
    app/src/    GitHub client, sync queue, UI
    app/        index.html, styles, manifest, service worker, icons
    scripts/    build (esbuild), local server, icon generator
