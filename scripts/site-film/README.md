# The site's film

The 60-second film in the front page's hero (`HERO_FILM` in registry/src/site-motion.ts). Everything of the app in it
is the app's own view, drawn frame by frame from this repository's code on the demo cast
(native/app/testdata/fleet.json: Release Room on Studio Mac). No workspace, machine, account, path or session of
anybody's is in it.

1. The takes. `cd native && FILM_SHOOT=<takes dir> go test ./app -run TestFilmShoot -count=1 -timeout 30m`
   (native/app/film_shoot_test.go) plays the script on the film's clock and writes every frame: `desk` (1200×750 ×2,
   seconds 9–55) and `phone` (390×844 ×3, seconds 40–55), each with a manifest (`desk.json`, `phone.json`: frame → file,
   the pointer's way, the marks). `FILM_STILLS=11,17.2,36` writes only those seconds; `FILM_TAKES=desk` only that take.
2. The page. `node scripts/site-film/build.mjs <takes dir> <out dir>` writes `film-zh.html` and `film-en.html`
   (film.src.html with the brand's own drawings from registry/assets/brand and the app's fonts) beside the takes and
   the music. A page is deterministic: `window.__ready()`, then `window.__seek(seconds)` draws that instant. Opened
   without `?rec` it is a player (space plays, with the music).
3. The frames. `node scripts/site-film/serve.mjs <out dir> 8791`, a headless Chrome with
   `--remote-debugging-port=9391` and its own `--user-data-dir` (never the Cookrew app), then
   `node scripts/site-film/record.mjs 9391 "http://127.0.0.1:8791/film-zh.html?rec" <frames dir> 0-1799 4`
   (1920×1080, 30 fps, one JPEG a frame; the same for `film-en.html`).
4. The cut, per language:
   `ffmpeg -framerate 30 -i <frames dir>/f%04d.jpg -i scripts/site-film/music/bgm.m4a -c:v libx264 -preset slow -crf 23 -maxrate 1400k -bufsize 2800k -pix_fmt yuv420p -c:a aac -b:a 160k -movflags +faststart -shortest <file>.mp4`
   to registry/assets/site (`cookrew-film.mp4` Chinese, `cookrew-film-en.mp4` English); the poster
   (`cookrew-film-poster.jpg`) is one frame without words, shared by both languages: frame 1320 (second 44) of
   `film-en.html?rec&bare`.
5. The stills. `node scripts/site-film/stills.mjs <takes dir> 9391` cuts the site's pictures of the app from the same
   takes (registry/src/site-frames.ts: the hero, agents, devices, hitlDesk, crewPhone, hitlPhone), with their narrower
   twins, and writes their sizes into registry/src/site-frame-sizes.ts.

The remaining site stills come from `TestSiteShoot`. First capture `release-notes.html` with headless Chromium at
1080×690 and 390×690 to `release-notes.png` and `release-notes-phone.png` in the capture directory. The app receives
those demo pages through its browser-frame path. Run `FILM_SHOOT=<capture dir> go test ./app -run '^TestSiteShoot$' -count=1` from `native`, then
`node scripts/site-film/panels.mjs <capture dir>` from the repository root to export day and night variants and update
`registry/src/site-frame-sizes.ts`.

The clock: the music is 120 BPM, so a beat is half a second and every cut in film.src.html sits on that grid (the mark
closes on second 8, the answer on 36, the last chord on 55). Moving a beat of the script means moving it in both
film_shoot_test.go and film.src.html.
