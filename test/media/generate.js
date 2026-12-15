// Generates the test media in test/static/media/, which the dev server serves at /static/media/. Look and colours: DESIGN.md.
// Needs ffmpeg on the PATH and Playwright's Chromium (or Google Chrome).
// Usage: node test/media/generate.js [job ...]   (no jobs: all of them; see JOBS below)
const { chromium } = require('@playwright/test');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUT = path.resolve(__dirname, '../static/media');
const FPS = 24;
const WORKERS = 4; // pages rendering at the same time

// Small files: test clips need the right timing, sizes and codecs, not a pristine picture.
// Keyframes every 2 s so stream renditions line up and seeking stays cheap.
const H264 = ['-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', '30', '-pix_fmt', 'yuv420p',
    '-g', String(FPS * 2), '-keyint_min', String(FPS * 2), '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '32k', '-movflags', '+faststart'];
const VP9 = ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '42', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-pix_fmt', 'yuv420p',
    '-c:a', 'libopus', '-b:a', '8k'];

const out = (...parts) => path.join(OUT, ...parts);
const freshDir = dir => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); return dir; };

function exited(proc) {
    return new Promise((resolve, reject) => {
        proc.on('error', reject);
        proc.on('close', code => code ? reject(new Error(`ffmpeg failed: ${proc.spawnargs.join(' ')}`)) : resolve());
    });
}
const ffmpeg = args => exited(spawn('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: 'inherit' }));

let free = WORKERS;
const waiting = [];
async function slot(fn) {
    while (free === 0) await new Promise(resolve => waiting.push(resolve));
    free--;
    try {
        return await fn();
    } finally {
        free++;
        waiting.shift()?.();
    }
}

// Runs fn with a page of this folder, in a browser of its own: pages sharing one browser stalled screenshots under load
function withPage(file, query, [width, height], scale, fn) {
    return slot(async () => {
        const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
        try {
            const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
            // Serve this folder from a fake origin so the font loads (file:// fonts are blocked by CORS)
            await page.route('https://media.local/**', route =>
                route.fulfill({ path: path.join(__dirname, new URL(route.request().url()).pathname) }));
            await page.goto(`https://media.local/${file}?${new URLSearchParams(query)}`);
            await page.evaluate(() => document.fonts.ready);
            return await fn(page);
        } finally {
            await browser.close();
        }
    });
}

// Steps scene.html frame by frame and pipes the frames into one ffmpeg run; outputs: [[...codec args, file], ...]
function renderClip({ css = [1280, 720], size, seconds, query, outputs }) {
    return withPage('scene.html', { ...query, duration: seconds }, css, size[0] / css[0], async page => {
        const proc = spawn('ffmpeg', ['-y', '-v', 'error',
            '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
            '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', // silent audio track, like a real video
            ...outputs.flatMap(o => ['-map', '0:v', '-map', '1:a', '-vf', `scale=${size[0]}:${size[1]}:flags=lanczos`, '-t', String(seconds), ...o]),
        ], { stdio: ['pipe', 'inherit', 'inherit'] });
        const done = exited(proc);
        proc.stdin.on('error', () => {}); // a dying ffmpeg rejects `done`; don't crash on the broken pipe first
        for (let i = 0; i < seconds * FPS; i++) {
            await page.evaluate(t => window.setTime(t), i / FPS);
            if (!proc.stdin.write(await page.screenshot({ type: 'jpeg', quality: 92 }))) {
                await new Promise(resolve => proc.stdin.once('drain', resolve));
            }
        }
        proc.stdin.end();
        await done;
    });
}

// One image of a page: PNG keeps transparency, JPEG for everything else
function shoot(file, query, css, scale, target, time = 0) {
    return withPage(file, query, css, scale, async page => {
        await page.evaluate(t => window.setTime?.(t), time);
        const png = target.endsWith('.png');
        await page.screenshot({ path: target, type: png ? 'png' : 'jpeg', ...(png ? { omitBackground: true } : { quality: 85 }) });
    });
}

// One fMP4 encode serves DASH (manifest.mpd) and HLS (master.m3u8). live.m3u8 lists the same segments without an end
// marker, which players treat as a live stream.
async function packageStream(dir, renditions) {
    await ffmpeg([
        ...renditions.flatMap(file => ['-i', file]),
        ...renditions.flatMap((file, i) => ['-map', `${i}:v`]), '-map', '0:a', '-c', 'copy',
        '-f', 'dash', '-seg_duration', '2', '-use_template', '1', '-use_timeline', '0', '-hls_playlist', '1',
        '-adaptation_sets', 'id=0,streams=v id=1,streams=a',
        '-init_seg_name', 'init_$RepresentationID$.m4s', '-media_seg_name', 'seg_$RepresentationID$_$Number%03d$.m4s',
        path.join(dir, 'manifest.mpd'),
    ]);
    for (const file of fs.readdirSync(dir).filter(f => /^media_\d+\.m3u8$/.test(f))) {
        // Drop the wall-clock stamps ffmpeg adds, so regenerating gives the same playlists
        const playlist = fs.readFileSync(path.join(dir, file), 'utf8').replace(/#EXT-X-PROGRAM-DATE-TIME:.*\r?\n/g, '');
        fs.writeFileSync(path.join(dir, file), playlist);
        fs.writeFileSync(path.join(dir, file.replace('media_', 'live_')), playlist.replace(/#EXT-X-(ENDLIST|PLAYLIST-TYPE:VOD)\r?\n/g, ''));
    }
    const master = fs.readFileSync(path.join(dir, 'master.m3u8'), 'utf8');
    fs.writeFileSync(path.join(dir, 'live.m3u8'), master.replace(/media_(\d+)\.m3u8/g, 'live_$1.m3u8'));
    renditions.forEach(file => fs.rmSync(file));
}

async function stream(name, seconds, query, ladder) {
    const dir = freshDir(out(name));
    const renditions = ladder.map(([w, h]) => path.join(dir, `_${h}p.mp4`));
    await Promise.all(ladder.map(([w, h, label], i) => renderClip({
        size: [w, h], seconds, query: { ...query, ...(label && { label }) }, outputs: [[...H264, renditions[i]]],
    })));
    await packageStream(dir, renditions);
}

const vttTime = s => new Date(s * 1000).toISOString().slice(11, 23);
const AD = { variant: 'ad', subtitle: 'Fluid Player test ad' };

const JOBS = {
    // Content (blue)
    content_60s: () => renderClip({
        size: [640, 360], seconds: 60, query: { title: 'Sample video', subtitle: 'Content · 60 s' },
        outputs: [[...H264, out('content_60s.mp4')], [...VP9, out('content_60s.webm')]],
    }),
    content_vertical_20s: () => renderClip({
        css: [720, 1280], size: [360, 640], seconds: 20, query: { title: 'Vertical video', subtitle: 'Content · 9:16 · 20 s' },
        outputs: [[...H264, out('content_vertical_20s.mp4')]],
    }),
    content_360_30s: () => renderClip({
        css: [1280, 640], size: [1280, 640], seconds: 30, query: { title: '360° video', subtitle: 'Front · 0°', vr: 1 },
        outputs: [[...H264, out('content_360_30s.mp4')]],
    }),
    // .mkv names with MP4 inside, like the CDN files the quality tests were written against
    quality: () => Promise.all([[1920, 1080, '1080p'], [1280, 720, '720p'], [854, 480, '480p']].map(([w, h, label]) => renderClip({
        size: [w, h], seconds: 20, query: { title: 'Sample video', subtitle: `Quality · ${label}`, label },
        outputs: [[...H264, '-f', 'mp4', out(`quality_${label}.mkv`)]],
    }))),
    stream: () => stream('stream', 30, { title: 'Adaptive stream', subtitle: 'HLS · DASH · 30 s' },
        [[640, 360, '360p'], [960, 540, '540p'], [1280, 720, '720p']]), // exact 16:9 sizes: DASH needs one aspect ratio per stream

    // Ads (amber)
    ad_5s: () => renderClip({ size: [640, 360], seconds: 5, query: { ...AD, title: 'Ad · 5 s' }, outputs: [[...H264, out('ad_5s.mp4')]] }),
    ad_15s: () => renderClip({ size: [640, 360], seconds: 15, query: { ...AD, title: 'Ad · 15 s' }, outputs: [[...H264, out('ad_15s.mp4')]] }),
    ad_360_10s: () => renderClip({
        css: [1280, 640], size: [1280, 640], seconds: 10, query: { ...AD, title: '360° ad', subtitle: 'Front · 0°', vr: 1 },
        outputs: [[...H264, out('ad_360_10s.mp4')]],
    }),
    ad_pod: () => Promise.all([1, 2, 3].map(n => renderClip({
        size: [640, 360], seconds: 3, query: { ...AD, title: `Ad ${n} of 3`, subtitle: 'Ad pod · 3 s' },
        outputs: [[...H264, out(`ad_pod_${n}of3.mp4`)]],
    }))),
    ad_stream: () => stream('ad_stream', 15, { ...AD, title: 'Ad stream', subtitle: 'HLS · 15 s' }, [[640, 360]]),

    // Unplayable: the first half of an MP4 whose index (moov, written at the end) is cut off
    broken: async () => {
        const whole = out('broken_whole.mp4');
        await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=2', '-c:v', 'libx264', '-f', 'mp4', whole]);
        const bytes = fs.readFileSync(whole);
        fs.writeFileSync(out('broken.mp4'), bytes.subarray(0, bytes.length >> 1));
        fs.rmSync(whole);
    },

    // Images
    poster: () => shoot('scene.html', { title: 'Sample video', subtitle: 'Content · 60 s' }, [1280, 720], 1, out('poster.jpg')),
    thumbnails: () => {
        freshDir(out('thumbnails'));
        return Promise.all(Array.from({ length: 13 }, (_, i) => {
            const n = String(i + 1).padStart(2, '0');
            return shoot('scene.html', { title: n, subtitle: 'Suggested video' }, [1280, 720], .5, out('thumbnails', `suggested_${n}.jpg`), i * 7);
        }));
    },
    banners: async () => {
        const query = ([w, h]) => ({ bubbles: 1, subtitle: `${w} × ${h} · Fluid Player test ad` });
        await Promise.all([
            shoot('banner.html', query([480, 90]), [480, 90], 1, out('banner_480x90.png')),
            shoot('banner.html', query([728, 90]), [728, 90], 1, out('banner_728x90.jpg')),
        ]);
        await ffmpeg(['-i', out('banner_480x90.png'), '-vf', 'split[a][b];[a]palettegen[p];[b][p]paletteuse', out('banner_480x90.gif')]);
    },
    logos: () => Promise.all([
        shoot('logo.html', {}, [200, 60], 1, out('logo.png')),
        shoot('logo.html', { hover: 1 }, [200, 60], 1, out('logo_hover.png')),
    ]),

    // Timeline previews cut from content_60s.mp4: one sprite, and one image per cue (both modes of the timeline module)
    timeline: async () => {
        const dir = freshDir(out('timeline'));
        const every2s = `select=not(mod(n\\,${FPS * 2})),scale=160:90`;
        const cues = 30; // 60 s / 2 s
        await ffmpeg(['-i', out('content_60s.mp4'), '-vf', `${every2s},tile=6x5`, '-frames:v', '1', '-q:v', '4', path.join(dir, 'sprite.jpg')]);
        await ffmpeg(['-i', out('content_60s.mp4'), '-vf', every2s, '-fps_mode', 'passthrough', '-q:v', '4', '-start_number', '1',
            path.join(dir, 'thumb_%02d.jpg')]);
        const vtt = src => 'WEBVTT\n\n' + Array.from({ length: cues }, (_, i) => `${vttTime(i * 2)} --> ${vttTime(i * 2 + 2)}\n${src(i)}\n`).join('\n');
        fs.writeFileSync(path.join(dir, 'sprite.vtt'), vtt(i => `/static/media/timeline/sprite.jpg#xywh=${i % 6 * 160},${Math.floor(i / 6) * 90},160,90`));
        fs.writeFileSync(path.join(dir, 'thumbs.vtt'), vtt(i => `/static/media/timeline/thumb_${String(i + 1).padStart(2, '0')}.jpg`));
    },
};
const LAST = ['timeline']; // needs content_60s.mp4

(async () => {
    const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(JOBS);
    const unknown = names.filter(name => !JOBS[name]);
    if (unknown.length) {
        throw new Error(`Unknown job(s): ${unknown.join(', ')}. Jobs: ${Object.keys(JOBS).join(', ')}`);
    }
    fs.mkdirSync(OUT, { recursive: true });
    const run = async name => {
        const start = Date.now();
        await JOBS[name]();
        console.log(`${name}: ${Math.round((Date.now() - start) / 1000)} s`);
    };
    await Promise.all(names.filter(name => !LAST.includes(name)).map(run));
    for (const name of names.filter(name => LAST.includes(name))) await run(name);
    process.exit(0); // a closed browser can leave a handle that keeps node waiting
})().catch(error => {
    console.error(error);
    process.exit(1);
});
