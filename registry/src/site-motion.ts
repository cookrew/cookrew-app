import { SITE_FRAMES, esc } from './site-shell'
import { tr } from './site-lang'

/**
 * THE FILM. The 60-second promo with music, in the front page's hero under the buttons so the headline and the
 * download stay in the first screen: 1920×1080 H.264 + AAC, faststart. It opens muted and loops; the controls let a
 * reader turn the sound on and scrub. Each language plays its own cut: English subtitles on the English pages,
 * Chinese on /zh. Since 2026-12-20 it shows the current interface: the app's own view on the demo cast, frame by
 * frame (scripts/site-film).
 */
export const HERO_FILM = {
  file: 'cookrew-film-en.mp4',
  fileZh: 'cookrew-film.mp4',
  poster: 'cookrew-film-poster.jpg',
  width: 1920,
  height: 1080,
  label: 'Cookrew: Jot it down. Agents take it on. (60-second film)',
  labelZh: 'Cookrew：记下来，智能体接手（60 秒宣传片）'
} as const

/**
 * The film, script-free. Reduced motion cannot strip an autoplay attribute without a script, so there are two players
 * and CSS shows one: the autoplaying one names its source only for no-preference (under reduce it loads nothing), and
 * the still one (poster and controls, preload none, sound on when played) is shown only under reduce.
 */
export function heroFilm(): string {
  const film = HERO_FILM
  const label = esc(tr(film.label, film.labelZh))
  const src = `${SITE_FRAMES}${tr(film.file, film.fileZh)}`
  const common = `playsinline controls poster="${esc(`${SITE_FRAMES}${film.poster}`)}" width="${film.width}" height="${film.height}" aria-label="${label}" title="${label}"`
  return `<div class="tf-film"><video class="f-auto" autoplay muted loop preload="metadata" ${common}><source src="${src}" type="video/mp4" media="(prefers-reduced-motion: no-preference)"></video><video class="f-still" preload="none" ${common}><source src="${src}" type="video/mp4"></video></div>`
}

export const HERO_FILM_STYLE =
  // The film is a hero card: it rests on a lilac card turned a little behind it (DESIGN.md · the tilt).
  '.tf-film{position:relative;isolation:isolate;width:min(92vw,960px);max-width:100%;aspect-ratio:16/9;margin:56px auto 0}' +
  ".tf-film::before{content:'';position:absolute;inset:0;z-index:-1;border-radius:26px;background:linear-gradient(135deg,var(--lilac-a),var(--lilac-b));transform:rotate(-2deg) translateY(5px)}" +
  '.tf-film video{display:block;width:100%;height:100%;object-fit:cover;border-radius:22px;background:var(--cream-md)}' +
  '.tf-film .f-still{display:none}' +
  '@media (prefers-reduced-motion:reduce){.tf-film .f-auto{display:none}.tf-film .f-still{display:block}}'
