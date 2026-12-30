<p align="center">
  <a href="https://www.fluidplayer.com/">
    <img src="https://raw.githubusercontent.com/fluid-player/fluid-player/master/.github/images/fluid-player-logo.svg" alt="Fluid Player" width="380">
  </a>
</p>

<p align="center">
  <strong>A free, open source HTML5 video player with video ads built in.</strong><br>
  MP4, HLS and MPEG-DASH, VAST and VPAID ads, subtitles and 360° video. No ad plugin needed.
</p>

<p align="center">
  <a href="https://github.com/fluid-player/fluid-player/releases/latest"><img src="https://img.shields.io/github/v/release/fluid-player/fluid-player?label=release" alt="Latest release"></a>
  <a href="https://www.npmjs.com/package/fluid-player"><img src="https://img.shields.io/npm/dm/fluid-player?label=npm%20downloads" alt="npm downloads per month"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/fluid-player/fluid-player" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://www.fluidplayer.com/"><b>Live demo</b></a> ·
  <a href="https://www.fluidplayer.com/#player-builder"><b>Player Builder</b></a> ·
  <a href="https://docs.fluidplayer.com/"><b>Documentation</b></a> ·
  <a href="https://www.fluidplayer.com/blog/"><b>Blog</b></a>
</p>

<p align="center">
  <a href="https://www.fluidplayer.com/">
    <img src="https://raw.githubusercontent.com/fluid-player/fluid-player/master/.github/images/player.jpg" alt="Fluid Player playing a video, with a preview thumbnail above the progress bar, subtitles and the control bar" width="800">
  </a>
</p>

## Quick start

Paste this into a page and replace `video.mp4` with your video:

```html
<video id="my-video" width="640" height="360">
  <source src="video.mp4" type="video/mp4">
</video>

<script src="https://cdn.fluidplayer.com/v3/current/fluidplayer.min.js"></script>
<script>
  fluidPlayer('my-video');
</script>
```

Always give the video a size. For a player as wide as the page, use `style="width: 100%; aspect-ratio: 16 / 9;"` instead of `width` and `height`.

The script includes the styles. `v3/current` is always the latest version 3 release. To stay on one version, use its number instead, for example `https://cdn.fluidplayer.com/3.62.0/fluidplayer.min.js`.

Prefer not to write code? Choose your options in the [Player Builder](https://www.fluidplayer.com/#player-builder) and copy the result.

### With npm

```bash
npm install fluid-player
```

```js
import fluidPlayer from 'fluid-player';
import 'fluid-player/src/css/fluidplayer.css';

const player = fluidPlayer('my-video'); // the id of a <video> on your page
```

Your bundler must be able to import CSS files. TypeScript types are included.

## Show a video ad

Add the address of your VAST tag and choose when the ad plays:

```html
<script>
  fluidPlayer('my-video', {
    vastOptions: {
      adList: [
        { roll: 'preRoll', vastTag: 'https://example.com/vast.xml', adText: 'Advertisement' },
        { roll: 'midRoll', vastTag: 'https://example.com/vast.xml', timer: '50%', adText: 'Advertisement' }
      ]
    }
  });
</script>
```

<p align="center">
  <img src="https://raw.githubusercontent.com/fluid-player/fluid-player/master/.github/images/ad.jpg" alt="A pre-roll video ad in Fluid Player, with an Advertisement label, a link to the advertiser and a Skip Ad button" width="800">
</p>

Your ad server must allow requests from your site with credentials (CORS): it has to name your site's address, `*` isn't enough. If an ad doesn't show, check its tag with the [VAST Tag Tester](https://www.fluidplayer.com/tools/vast-tag-tester/).

## Features

**Ads**
- Ads before, during and after the video, and when the viewer pauses
- Video ads and image banners from VAST tags, including wrappers and ad pods
- Backup tags when an ad can't be loaded, and optional VPAID support
- Skip button, call to action and ad label

**Playback**
- MP4 and other formats the browser can play
- HLS and MPEG-DASH streams, live or on demand. Their libraries only load when needed
- Quality menu and playback speed
- 360° video (experimental)

**For viewers**
- Subtitles and preview thumbnails on the progress bar
- Mini player, theatre mode and fullscreen
- Keyboard shortcuts, and double tap to skip on mobile
- Remembers volume, speed and quality

**For your site**
- Your own colour, logo, title, poster and right-click menu
- [Methods](https://docs.fluidplayer.com/api/controls-api) and [events](https://docs.fluidplayer.com/api/event-api) to control the player from your code
- Suggested videos at the end

See every option in the documentation: [layout](https://docs.fluidplayer.com/configuration/layout), [ads](https://docs.fluidplayer.com/configuration/advertisements), [subtitles](https://docs.fluidplayer.com/configuration/subtitles), [previews](https://docs.fluidplayer.com/configuration/previews) and [streaming](https://docs.fluidplayer.com/streaming/streaming-support).

## Use it with

[React](https://www.fluidplayer.com/blog/react-video-player-with-ads/) ·
[Vue](https://www.fluidplayer.com/blog/vue-video-player-with-ads/) ·
[Next.js](https://www.fluidplayer.com/blog/nextjs-video-player-with-ads/) ·
[Angular](https://docs.fluidplayer.com/integration/using-fluid-player-with-angular) ·
[Hugo](https://www.fluidplayer.com/blog/hugo-video-player-with-ads/) ·
[WordPress](https://docs.fluidplayer.com/integration/wordpress)

## Help and contributing

- **Found a bug or have an idea?** [Search the issues](https://github.com/fluid-player/fluid-player/issues), then [open a new one](https://github.com/fluid-player/fluid-player/issues/new/choose).
- **Want to change the code?** Read the [contributing guide](CONTRIBUTING.md) first. To run the player locally:

  ```bash
  git clone https://github.com/fluid-player/fluid-player.git
  cd fluid-player
  yarn install
  yarn start
  ```

  Then open http://localhost:8080.
- **What's new?** See the [releases](https://github.com/fluid-player/fluid-player/releases) and the [changelog](CHANGELOG.md).

## License

Fluid Player is free to use, also commercially, under the [MIT License](LICENSE).

The pictures on this page show frames from [Spring](https://studio.blender.org/projects/spring/) and [Charge](https://studio.blender.org/projects/charge/), © Blender Foundation, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
