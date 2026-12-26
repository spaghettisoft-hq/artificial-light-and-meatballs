# Website

One static page, for `alm.spaghettisoft.com`. No framework, no cookies and no tracking.

```sh
mise run site                      # or: npm --prefix apps/site ci && npm --prefix apps/site run dev
npm --prefix apps/site test        # the numbers on the page
npm --prefix apps/site run build && npm --prefix apps/site run e2e   # a whole visit, in Chromium and WebKit
```

## What it takes from elsewhere

| What | From |
| --- | --- |
| Who ALM works with, and what a clip costs | `providers/registry.json`, at the build. A new provider is on the page by itself once it is switched on, with its first letter until `src/logos.ts` has its logo |
| Colors and type | `apps/web/src/theme/tokens.css`, the theme `studio-dark` |
| The Projectionist | `apps/web/src/art`. The page only adds the arm |
| The mark and the icons | `brand/mark/c` and `apps/web/public` |

## The clips

They are recordings of the real app, and recordings never go into Git. They are files of the release that `media.json` names, and it pins each by its SHA-256. Without them the page shows a still from `src/pictures` in place of each clip.

```sh
npm run media                      # gets them from the release, and checks them
npm run media -- --from <folder>   # takes them from a folder instead
npm run media -- --pin <folder>    # writes media.json for new ones
```

To change a clip:

1. Pin the new ones, and give `release` in `media.json` the next name, such as `site-media-2`. A published page may still use the old release.
2. When the times in the writers' room moved, change `data-at` in `index.html`.
3. Make the release **as a prerelease**, so that no installed app takes it for an update: `gh release create site-media-2 --prerelease --title "Website clips 2" <folder>/*.mp4`.

## Publish it

Run the workflow **Website** on `main` by hand. Before the first time, a maintainer has to:

1. Make the release with the clips, as above.
2. Set the source of GitHub Pages to **GitHub Actions**, in the repository's settings.
3. Point `alm.spaghettisoft.com` to `spaghettisoft-hq.github.io` with a CNAME record, enter it as the custom domain under Pages, and turn on **Enforce HTTPS**.
