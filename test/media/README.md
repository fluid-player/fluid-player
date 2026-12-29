# Test media

Clips, streams and images for the e2e tests and the demo pages, so nothing depends on third-party hosts.
They live in `test/static/media/`, which `npm start` serves at `/static/media/`. Look and colours: `DESIGN.md`.

Every clip shows its own timecode (top right). Content is blue, ads are amber.

## Regenerate

The files are committed, so running the tests needs nothing extra. To change or add media you need ffmpeg and Playwright's
Chromium (or Google Chrome):

```bash
node test/media/generate.js              # everything, about 2 minutes
node test/media/generate.js ad_5s logos  # only some jobs (names in generate.js)
```

## Catalogue

| File | What | Size |
|---|---|---|
| **Content** | | |
| `content_60s.mp4` / `.webm` | 640×360, 60 s; H.264/AAC and VP9/Opus | 664 / 516 KB |
| `content_3s.webm` | 640×360, 3 s; VP9/Opus, for tests that need the video to end quickly (autoplay) | 25 KB |
| `content_vertical_20s.mp4` | 360×640, 20 s | 180 KB |
| `content_360_30s.mp4` | 1280×640 equirectangular, 30 s; front (0°) at the centre | 768 KB |
| `quality_1080p.mkv`, `_720p`, `_480p` | 20 s at real resolutions, MP4 inside (the `.mkv` names are on purpose) | 892 / 512 / 304 KB |
| `stream/` | 30 s, 360p / 540p / 720p: `master.m3u8` (HLS), `manifest.mpd` (DASH) | 1.8 MB |
| **Ads** | | |
| `ad_5s.mp4`, `ad_15s.mp4` | 640×360 | 56 / 168 KB |
| `ad_pod_1of3.mp4` … `3of3` | 3 s each, numbered for pod order | 36 KB each |
| `ad_360_10s.mp4` | 1280×640 equirectangular; VR mode needs `mediaType="360"` on the VAST MediaFile | 248 KB |
| `ad_stream/` | 15 s, 360p: `master.m3u8` | 240 KB |
| **Images** | | |
| `poster.jpg` | 1280×720, the first frame of `content_60s` | 38 KB |
| `thumbnails/suggested_01.jpg` … `13` | 640×360, numbered, for suggested videos | 208 KB |
| `timeline/sprite.jpg` + `sprite.vtt` | Timeline preview of `content_60s`: 30 cues of 2 s in one sprite | 184 KB with the next row |
| `timeline/thumb_01.jpg` … `30` + `thumbs.vtt` | The same cues, one image each | |
| `banner_480x90.png`, `banner_728x90.jpg`, `banner_480x90.gif` | Ad banners for non-linear and on-pause ads | 31 / 11 / 19 KB |
| `logo.png`, `logo_hover.png` | 200×60, transparent, for `layoutControls.logo` | 11 KB each |
| **Errors** | | |
| `broken.mp4` | Half an MP4 without its index: never plays | 92 KB |

About 7 MB in all.

Chrome now plays HLS natively, and the player then skips hls.js (no quality menu); Firefox, which
the e2e tests use, goes through hls.js. Set `hls: { overrideNative: true }` to get hls.js everywhere.
