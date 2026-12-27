// SCREENSHOTS IN A PROMPT, AS PICTURES (owner, 2026-11-01): the prompt box
// and the CHAT/LOG views draw a prompt's screenshots. Which paths in a
// prompt are pictures, and taking one out of the draft again.

import { describe, expect, it } from 'vitest'
import { imageMimeOf, imagePathsIn, mediaMimeOf, pictureKindOf, withoutImagePath, namesAnotherComputer } from '../src/shared/prompt-images'

const SHOT = '/Users/me/.cookrew/attachments/pasted-image-1.png'

describe('imageMimeOf', () => {
  it('knows the picture files by extension, any case', () => {
    expect(imageMimeOf('/a/b.PNG')).toBe('image/png')
    expect(imageMimeOf('/a/b.jpeg')).toBe('image/jpeg')
    expect(imageMimeOf('/a/b.jpg')).toBe('image/jpeg')
    expect(imageMimeOf('/a/b.webp')).toBe('image/webp')
    expect(imageMimeOf('/a/b.gif')).toBe('image/gif')
  })

  it('anything else is not a picture', () => {
    expect(imageMimeOf('/a/b.pdf')).toBeNull()
    expect(imageMimeOf('/a.png/readme')).toBeNull()
    expect(imageMimeOf('/a/png')).toBeNull()
  })
})

describe('imagePathsIn', () => {
  it('finds the absolute image paths among the words', () => {
    expect(imagePathsIn(`look at ${SHOT} please`)).toEqual([SHOT])
    expect(imagePathsIn(`${SHOT}\n${SHOT.replace('1', '2')} both`)).toEqual([SHOT, SHOT.replace('1', '2')])
  })

  it('a path escaped as a terminal drop is (a space in it) is read back whole', () => {
    expect(imagePathsIn('see /Users/me/Desktop/Screen\\ Shot\\ 1.png now')).toEqual(['/Users/me/Desktop/Screen Shot 1.png'])
  })

  it('relative paths, words and other files are not pictures to draw', () => {
    expect(imagePathsIn('shot.png src/a.ts /tmp/notes.txt and [Image #1]')).toEqual([])
  })

  it('a path named twice is drawn once', () => {
    expect(imagePathsIn(`${SHOT} vs ${SHOT}`)).toEqual([SHOT])
  })

  it('a path that begins with two separators is another computer on Windows, and never a picture', () => {
    // An address pasted without its scheme is one by accident.
    expect(imagePathsIn('see //files.example/share/shot.png and //cdn.example/x/y.png')).toEqual([])
    // Escaped as a terminal drop is, it is the same path.
    expect(imagePathsIn('see /\\/files.example/share/shot.png')).toEqual([])
    expect(imagePathsIn(`${SHOT} //files.example/share/shot.png`)).toEqual([SHOT])
    expect(namesAnotherComputer('\\\\files\\share\\shot.png')).toBe(true)
    expect(namesAnotherComputer('/\\files/share/shot.png')).toBe(true)
    expect(namesAnotherComputer('/Users/me/shot.png')).toBe(false)
    expect(namesAnotherComputer('C:\\Users\\me\\shot.png')).toBe(false)
  })
})

describe('withoutImagePath', () => {
  it('takes the path out with the space that set it apart', () => {
    expect(withoutImagePath(`look at ${SHOT} please`, SHOT)).toBe('look at please')
    expect(withoutImagePath(`${SHOT} `, SHOT)).toBe('')
    expect(withoutImagePath(`fix this ${SHOT}`, SHOT)).toBe('fix this')
  })

  it('an escaped path goes as the escaped token it is in the text', () => {
    expect(withoutImagePath('a /x/Screen\\ Shot.png b', '/x/Screen Shot.png')).toBe('a b')
  })

  it('other words and other paths stay', () => {
    const other = '/x/other.png'
    expect(withoutImagePath(`${SHOT} ${other} hi`, SHOT)).toBe(`${other} hi`)
  })
})

// MEDIA, DRAWN AS PICTURES (owner, 2026-12-04): a video or a PDF a prompt names by path is drawn as a thumb
// the way a screenshot is (the reader hands back its QuickLook picture); imageMimeOf still means a real image.
describe('media named in a prompt', () => {
  it('knows videos and PDFs by extension, any case, apart from images', () => {
    expect(mediaMimeOf('/a/b.MOV')).toBe('video/quicktime')
    expect(mediaMimeOf('/a/b.mp4')).toBe('video/mp4')
    expect(mediaMimeOf('/a/b.m4v')).toBe('video/x-m4v')
    expect(mediaMimeOf('/a/b.webm')).toBe('video/webm')
    expect(mediaMimeOf('/a/b.pdf')).toBe('application/pdf')
    expect(mediaMimeOf('/a/b.png')).toBeNull()
    expect(imageMimeOf('/a/b.mov')).toBeNull()
  })

  it('a drawn picture is an image or a medium, and says which', () => {
    expect(pictureKindOf('/a/b.png')).toBe('image')
    expect(pictureKindOf('/a/b.mov')).toBe('video')
    expect(pictureKindOf('/a/b.PDF')).toBe('pdf')
    expect(pictureKindOf('/a/b.txt')).toBeNull()
  })

  it('a prompt’s videos and PDFs are among its pictures, in order, and come out again', () => {
    const mov = '/Users/me/.cookrew/attachments/Screen Recording 1.mov'
    const text = `see /Users/me/a.pdf and /Users/me/.cookrew/attachments/Screen\\ Recording\\ 1.mov and ${SHOT}`
    expect(imagePathsIn(text)).toEqual(['/Users/me/a.pdf', mov, SHOT])
    expect(withoutImagePath(text, mov)).toBe(`see /Users/me/a.pdf and and ${SHOT}`)
  })
})
