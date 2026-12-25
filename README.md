# Git Graphs

See who any GitHub user builds with. Type a username and get their collaboration graph.

**[Open Git Graphs](https://gitgraphs.vercel.app)**

![antfu's 15 strongest connections around a table, each with a ring for commits, follows, stars and forks](docs/overview.png)

- **Overview:** the 15 strongest connections, with everything below added up into one score.
- **Commits:** who has the most commits in the repos they share, and which repos those are. Filter it to the user's own repos or to other people's.
- **Forks:** who made their own copy of the user's repos.
- **Follows:** mutual follows, following and followers.
- **Stars:** whose repos the user has starred most.
- **Projects:** every public project the user owns or has committed to, from the biggest to the smallest. Open one to see its top 15 committers.

Every tab has its own link and can be saved as a PNG.

## Two ways to look at it

**Orbit**, the default, seats the 15 strongest people around a table. The strongest is at the bottom, closest in, and the ring around each portrait shows what their score is made of. Drag to turn and tilt it.

**Network** draws up to 160 people and the repos between them. Circles are people and squares are repos. A line's colour says what kind of tie it is, and its thickness how strong. Teams end up next to each other because the repos they share pull them together. Drag points around, scroll to zoom, and hover to trace someone's connections.

![The network around antfu: people, the repos they share, and lines for commits, forks, follows and stars](docs/network.png)

Switch at the top right of the graph. The site remembers your choice. In both, pick anyone to see what ties them together and jump to their own graph, and watch the graph being built while it loads.

## The score

| Tie | Points |
| --- | --- |
| Commits | Up to 45. 10 commits is about 15, 100 is about 30, 1,000 or more is 45 |
| Shared repos | 5 each, up to 15 |
| Follows | 10 for each direction |
| Stars | 5 for each of their repos the user starred, up to 10 |
| Forks | 5 for each of the user's repos they forked, up to 10 |

The rules live in `scoreOf` in `public/data.js`.

## Run it

You need Node 20 or newer and a GitHub token. There is nothing to install.

1. Create a [classic token](https://github.com/settings/tokens/new) with **no scopes ticked**. It only reads public data.
2. Copy `.env.example` to `.env` and paste the token after `GITHUB_TOKEN=`.
3. Run `npm run dev` and open http://localhost:3000.

Run the tests with `npm test`.

## Deploy your own

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FRoshaanT1%2FGit-Graphs&env=GITHUB_TOKEN&envDescription=A%20GitHub%20token%20with%20no%20scopes%20ticked)

It asks for one setting, `GITHUB_TOKEN`: the same kind of token as above. To count page views, turn on Web Analytics for the project in Vercel.

Answers are cached for 6 hours, and committer lists for 24. A first lookup reads up to 80 repos, and checks follows one by one for accounts with long follower lists. GitHub allows a token 5,000 of these requests an hour. When the limit is reached, the server stops asking until it resets.

## When something fails

A lookup has four chances to work:

1. The server asks GitHub, and asks a second time if GitHub is slow.
2. If GitHub can't answer, the last good answer is used, for up to 30 days.
3. If there is none, the visitor's own browser asks GitHub's public API, with the visitor's own allowance of 60 requests an hour. This reads less, and the page says so.
4. If something is still missing, the page says exactly what, and offers to retry.

## What the numbers mean

- Commits are what GitHub's contributors list reports for each repo's default branch. Commits made with an email that isn't linked to a GitHub account are not counted.
- The commit ranking counts repos the user has committed to and either owns or is a top 15 committer in. One commit to a huge project doesn't make its maintainers teammates.
- It covers the user's 40 most active projects, and up to 80 when many of them turn out to be copies.
- Repos that carry another repo's history, such as translations and hard forks, count once. Forks and bots are left out.
- GitHub won't list committers for repos with an enormous history, such as Linux. The page says so when that affects someone.
- GitHub doesn't reveal who starred someone else's repos, so stars only count in one direction.
- The latest 100 forks of each of the 10 most starred repos are read. Private forks and organisations are left out.
- The latest 500 followers, 1,000 followed accounts and 300 stars are read. Beyond that, follows are checked one by one for the people shown, and anything unchecked is marked as such.

## Privacy

Git Graphs shows only what GitHub already shows publicly. Private repos are dropped on the server, email addresses are never read, and there are no accounts or cookies. Pages about people ask search engines not to index them.

Page views are counted with [Vercel Web Analytics](https://vercel.com/docs/analytics/privacy-policy), which uses no cookies. The usernames and repos people look up are removed from the address before a view is counted.

If you don't want to appear on the site, [open an issue](https://github.com/RoshaanT1/Git-Graphs/issues) from your account and your username will be hidden.

## How the code is laid out

- `api/` and `lib/github.js`: the serverless functions and all their GitHub access
- `public/direct.js`: the browser's own route to GitHub, for when the server can't answer
- `public/data.js`: ranking, scoring and copy detection
- `public/app.js`: pages, panel and loading
- `public/analytics.js`: page view counts, with names removed
- `dev.js`: local server that stands in for Vercel

The network view:

- `public/graph.js`: which points and lines each view draws
- `public/force.js`: the physics that lays them out, without a library
- `public/network.js`: drawing, names, zooming, dragging and saving

The orbit view:

- `public/layout.js`: where everything stands on the table, for each tab
- `public/camera.js`: perspective, fitting the stage, and springs
- `public/labels.js`: finds room for every label so none overlap
- `public/table.js`: animation, turning, picking and saving
- `public/painter-gl.js`: light, shadows and focus, in WebGL2 without a library
- `public/painter-2d.js`: the same picture on a plain canvas, for browsers without WebGL2

## Licence

MIT. The Archivo typeface is under the SIL Open Font License (`public/fonts/LICENSE.txt`).
