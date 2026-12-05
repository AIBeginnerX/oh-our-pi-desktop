# Funnel: landing traffic, analytics and UTM

This site is only top of the funnel. OOP stays open source and free, so the goal here is not
revenue but people: **install → first run → read the blog / subscribe**. Nothing in the app
sends anything (the app has no telemetry and stays that way); only this web page is measured.

## Analytics

- Cloudflare Web Analytics, JS snippet at the end of `index.html` (`beacon.min.js`, token
  `2b00a9e3877a47a58d5591ff69be89cb`, site `oop-desktop.github.io`).
- Cookieless, no per-visitor tracking, no consent banner needed. Dashboard:
  <https://dash.cloudflare.com> → Web analytics → `oop-desktop.github.io`.
- If the snippet is ever regenerated, keep the token and put it back in `index.html`; the
  release copy must carry it too (this folder is published as-is, see `README.md`).

## Where traffic lands

| Where | Link | Medium |
| --- | --- | --- |
| Header nav "Blog" | `https://aiedu4u.tistory.com/` | `nav` |
| Install section, under the install steps ("Stuck after installing?") | `https://aiedu4u.tistory.com/` | `install-cta` |

Both links carry `utm_source=oop-landing&utm_campaign=oop-funnel` and their own
`utm_medium`. Nothing else on the page goes off-site except GitHub (repository, releases,
license), which is not tagged.

## UTM rules

Use these exact values in every post, release note and profile link. Lowercase, no spaces.

`utm_source` — where the link is published:

| Value | Used for |
| --- | --- |
| `blog` | posts on aiedu4u.tistory.com |
| `x` | X / Twitter |
| `instagram` | Instagram |
| `threads` | Threads |
| `facebook` | Facebook |
| `github` | GitHub (README, releases, issue comments) |

`utm_medium` — what kind of placement it is:

| Value | Used for |
| --- | --- |
| `post` | a feed post or a blog post body |
| `reel` | short video (Instagram Reels, TikTok-style clips) |
| `thread` | a thread / multi-post chain |
| `profile` | bio, profile link, pinned link |
| `release-note` | a GitHub release note or "What's new" entry |

`utm_campaign` — always `oop-<version>` with dots replaced by dashes:
`oop-v0-0-168`, `oop-v0-0-169`, … Use the version the post is about; use the next version when
the post is not tied to a release (for example a general tutorial).

The landing page itself uses `utm_campaign=oop-funnel`, and `utm_source=oop-landing`, so its
traffic can be told apart from blog/X traffic in the blog's own stats.

Examples:

```
https://oop-desktop.github.io/?utm_source=blog&utm_medium=post&utm_campaign=oop-v0-0-168
https://oop-desktop.github.io/?utm_source=x&utm_medium=thread&utm_campaign=oop-v0-0-168
https://oop-desktop.github.io/?utm_source=github&utm_medium=release-note&utm_campaign=oop-v0-0-168
```

## What to look at

1. **Visits and page views** on Cloudflare Web Analytics — did the post move anything.
2. **Referrers** — which `utm_source` shows up (blog, X, Instagram, …).
3. **The blog**, not the landing, is where a reader becomes a subscriber: check the blog's own
   stats for sessions that arrived with `utm_source=oop-landing` (nav / install-cta).
4. Install counters come from GitHub release downloads; compare them against the same period,
   because a release note and a post usually land together.
