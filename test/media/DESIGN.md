# Test media design system

Look of the generated test clips, taken from the fluidplayer.com home hero (its `site.min.css`, December 2026).
`scene.html` (clips, thumbnails, poster), `banner.html` and `logo.html` implement it; `generate.js` renders them (see `README.md`).

## Colour

| Token | Value | Use |
|---|---|---|
| Background | `linear-gradient(165deg, #175f99 0%, #2f86c4 45%, #49aee6 100%)` | Frame base |
| Brand | `#22baed` | Goo bubbles, accents |
| Brand mid / deep | `#3d9ad4` / `#237fad` | Accents |
| Action | `#175f99` | Darkest blue |
| Shadow tint | `rgba(8, 50, 90, .22–.3)` | Bubble and text shadows |
| Text | `#fff`, subtitle `rgb(255 255 255 / .9)` | All text on the blue |

## Type

Open Sans, variable 300–800 (`fonts/`, SIL Open Font License).

| Role | Weight | Line height | Letter spacing | Size in video |
|---|---|---|---|---|
| Title | 700 | 1.08 | -0.03em | 11% of frame height |
| Subtitle | 400 | 1.5 | 0 | 3.9% of frame height |

Text is centred, with a soft `0 2px 24px rgba(8, 50, 90, .3)` shadow so it stays readable over the light bubbles.

## Bubbles, back to front

| Layer | Count | Size (1280 px frame) | Fill | Effect |
|---|---|---|---|---|
| Far | 3 | 30–42vw | `150deg #1c679f → #2b85c2` | Opacity .9 |
| Mid | 4 | 9–18vw | `135deg #3f97d3 → #74b9e6` | Opacity .75, shadow `0 20px 60px` |
| Goo | 2 clusters of 4 | 22% of a 36–45vw box | `140deg #9beaff → #22baed` | SVG goo filter: circles melt together |
| Near | 7 | 1.4–4vw | Light `#8cc4ec → #4a9bd6`, even ones dark `#2f8fd0 → #17609a` | Shadow `0 10px 30px` |
| Front | 3 | 6–9vw | As near | Blur .7vw: out-of-focus foreground |

Blobs are organic shapes (8-value `border-radius`, aspect ratio 1.1–1.15), never circles; only the goo circles are round.

## Motion

- Every blob morphs (shape, scale ±7%, rotate up to 13°) and wanders on x and y, all `ease-in-out`.
- Periods differ per blob (morph 15–44 s, wander 7.65× and 9.68× that), so nothing moves in sync.
- Goo circles orbit their cluster over 112–171 s and merge and split.
- The site is slow; clips play it 6× faster (`SPEED` in `scene.html`) so a 5 s clip shows about 30 s of the site.

## Ad variant

Ads use the same scene in amber (`?variant=ad`), the opposite of the content blue and distinct for colour-blind viewers too, plus "Ad" in the title.

| Part | Content | Ad |
|---|---|---|
| Background | `#175f99 → #2f86c4 → #49aee6` | `#b3470f → #d9691c → #f2913a` |
| Far | `#1c679f → #2b85c2` | `#b9500f → #d4701f` |
| Mid | `#3f97d3 → #74b9e6` | `#e8863a → #f6b26b` |
| Goo | `#9beaff → #22baed` | `#ffe39a → #ffae1a` |
| Near / front | `#8cc4ec → #4a9bd6`, dark `#2f8fd0 → #17609a` | `#fbc98c → #e98a35`, dark `#d06a1c → #a3420c` |
| Shadow tint | `rgba(8, 50, 90, …)` | `rgba(90, 40, 8, …)` |

## Timecode

Every clip shows its own time, top right, clear of the player's controls, ad label and logo (top left):
`0:39.4 / 1:00`, with tenths, so a screenshot shows exactly where playback is. Quality renditions add their label: `720p · 0:39.4 / 0:20`.
Open Sans 600, tabular figures, white on a pill of the shadow tint at 45%.

## 360°

Equirectangular 2:1 frames. The title marks the front (0°, frame centre); `90°`, `180°` (the seam) and `270°` sit on the equator
so a rotation is visible. Keep text near the equator: it stretches towards the poles.

## Banners (ads)

Amber, calm: the frame gradient plus three still, low-contrast blobs, never behind the text. An "AD" pill, title, size subtitle and
a white "Learn more" pill like the site's light button, with a faint white inner edge so the banner stands out on the video.
Laid out for wide sizes (480×90, 728×90).

## Logo

Transparent PNG: a cyan goo-style blob and "Test logo" in white with a soft shadow; the hover image turns cyan.

## Left out from the site

- The white "melt" at the bottom of the hero: it would sit under the player's white controls.
- Scroll parallax.
