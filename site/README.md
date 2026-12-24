# Envryn website

The site at <https://gr33nops.github.io/Envryn/>. Plain HTML, CSS and one small script, with no dependencies and no third-party requests.

```powershell
npm run site:build
```

This writes `site/dist`. Serve that folder with any static server to preview it.

- **Version and download sizes** come from the latest GitHub release when the site is deployed. A local build uses `release.json`.
- **The key recognition demo** reads its rules from `crates/envryn-core/src/classify.rs`, so it matches the app.
- **Product images** come from `npm run screenshots:site`, which writes PNGs to `test-results/site`. Convert them to WebP in `public/img`.

Merging a change to `main` deploys it through `.github/workflows/pages.yml`. Publishing a release redeploys it too.

The headings use [Archivo](https://github.com/Omnibus-Type/Archivo) under the SIL Open Font License, included in `public/fonts`.
