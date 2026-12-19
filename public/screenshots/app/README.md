# App landing screenshot provenance

These are genuine signed-in simulator captures selected for the `/app` marketing page
on 2026-11-17. They show the BookHive public account, not fabricated UI or sample
credentials. No sync-credential or private-file screen is included.

Source directory: `bookhive-release-media/website-theme-refresh/` (local release media,
outside this repository). Captured from the working tree based on main `27b04d7f`,
Expo SDK 58, after account re-sync and refreshing the iPad cache. These include
unpublished shared-colour and iPad-layout changes, not proof of a new store binary.

| Published stem | Source PNG         | Published size |
| -------------- | ------------------ | -------------- |
| `home`         | `home.png`         | 600 × 1304     |
| `my-books`     | `my-books.png`     | 560 × 1218     |
| `discover`     | `discover.png`     | 560 × 1218     |
| `profile`      | `profile.png`      | 560 × 1218     |
| `book-details` | `book-details.png` | 440 × 957      |
| `progress`     | `progress.png`     | 440 × 957      |
| `ipad-home`    | `ipad-home.png`    | 1240 × 1653    |

Each stem has a light image and a `-dark` counterpart, followed by the capture revision
`-20261117` before `.png`/`.webp`. New filenames bypass stale CDN images from earlier
captures. The page follows the active site theme. Discover genuinely shows this local catalogue's empty genre state.
All source images were visually reviewed before selection. The progress
editor is unsaved; no reading data was modified for this page. Captures retain
their full composition and aspect ratio, with no reconstructed text or UI.

PNG fallbacks are proportionally downscaled, stripped of metadata and losslessly
compressed, rather than shipping the multi-megabyte originals. Phone exports provide
at least 2× density for the landing page's device frames; iPad supports up to a 620px slot.
WebP versions were generated from these PNGs using:

```sh
magick SOURCE.png -resize WIDTHx -strip -define png:compression-level=9 NAME.png
cwebp -preset picture -q 80 -m 6 NAME.png -o NAME.webp
```

Combined WebP payload is approximately 369 KiB (378,332 bytes) for both theme sets.
Each capture starts loading only when its active theme is visible in the viewport. The iPhone
Home capture on `/app` is high-priority once visible. Without JavaScript, the light capture
uses native lazy loading.
