package app

import (
	"math/rand/v2"
	"strings"
	"testing"
)

// Spoken replies, dictation and attachments against the TS.
func TestPromptSpeechAndAttachMatchRenderer(t *testing.T) {
	r := &promptRand{rand.New(rand.NewPCG(8, 13))}
	bits := []string{"# Heading", "## 标题", "- item one", "1. first", "> quoted line", "plain words here.", "这是中文句子。", "还有一句！再来",
		"**bold** and *italic* and `code`", "[a link](https://x.dev/a)", "![pic](p.png)", "see https://www.example.com/path?q=1 now",
		"/Users/me/src/app/main.go:12:4", "src/renderer/src/prompt/x.ts", "| a | b |", "|---|---|", "| 中 | 🚀 |", "---",
		"```go\nfunc x() {}\n```", "~~~\nfence", "⏺ Done ✓ ● •", "Emoji 😀👍🏽 ❤️ end", "İstanbul, Σίσυφος.", "a;b:c,d", "<b>tag</b>",
		"A very long sentence that keeps going and going with many words in it, more than a voice should take in one breath, so it splits somewhere",
		"很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的中文没有标点", "", "\r\n", "x.y z. end?"}
	mdOf := func() string {
		var parts []string
		for i := 1 + r.IntN(7); i > 0; i-- {
			parts = append(parts, bits[r.IntN(len(bits))])
		}
		return strings.Join(parts, []string{"\n", "\n\n", " "}[r.IntN(3)])
	}
	paths := []string{"/tmp/a.png", "/tmp/My File.PNG", "/Users/x/图片 1.jpeg", "/tmp/doc.pdf", "/tmp/notes.txt", "", "/tmp/İ.GIF", "/tmp/a\tb.webp",
		"/tmp/x.png", "rel/a.png", "/tmp/emoji🚀.png", "/tmp/(1).jpg", "/tmp/Screen Recording 1.MOV", "/tmp/clip.webm", "/tmp/İ.Mp4"}
	drafts := []string{"", "hello", "hello /tmp/a.png", "/tmp/a.png hello", "words /tmp/My\\ File.PNG /tmp/x.png", "a /tmp/doc.pdf ", "中文 /tmp/x.png  ",
		"/tmp/a.png /tmp/a.png", "x\\ /tmp/a.png", "/tmp/İ.GIF", "trailing ", "see /tmp/Screen\\ Recording\\ 1.MOV and /tmp/doc.pdf", "/tmp/clip.webm words"}
	var cases []promptCase
	for i := 0; i < 2400; i++ {
		switch i % 3 {
		case 0:
			cases = append(cases, promptCase{"speak", []any{mdOf()}})
		case 1:
			cases = append(cases, promptCase{"heard", []any{drafts[r.IntN(len(drafts))], []string{"", "  ", "你好", "send it 🚀", " İ "}[r.IntN(5)],
				[]string{"", "mac", "web", "phone"}[r.IntN(4)], []string{"idle", "hearing", "closing"}[r.IntN(3)]}})
		default:
			var ps []string
			for j := r.IntN(4); j > 0; j-- {
				ps = append(ps, paths[r.IntN(len(paths))])
			}
			if ps == nil {
				ps = []string{}
			}
			cases = append(cases, promptCase{"attach", []any{drafts[r.IntN(len(drafts))], ps, paths[r.IntN(len(paths))],
				[]string{"image/png", "image/jpeg", "image/svg+xml", "image/X-ICON", "text/plain", "image/"}[r.IntN(6)]}})
		}
	}
	runPromptOracle(t, cases, func(c promptCase) any {
		switch c.Fn {
		case "speak":
			var md string
			argsAs(t, c, &md)
			text := speakableText(md, speakMax)
			return map[string]any{"text": text, "short": speakableText(md, 80), "chunks": speechChunks(text), "cjk": hasCjk(md)}
		case "heard":
			var draft, heard, ear, phase string
			argsAs(t, c, &draft, &heard, &ear, &phase)
			return []string{withHeard(draft, heard), earSays(ear, phase, heard)}
		case "attach":
			var draft, path, mime string
			var ps []string
			argsAs(t, c, &draft, &ps, &path, &mime)
			quoted := []string{}
			for _, p := range ps {
				quoted = append(quoted, shellQuotePath(p))
			}
			return map[string]any{"quoted": quoted, "tokens": pictureTokens(draft), "shown": shownWords(draft), "withShown": withShownWords(draft, path),
				"attached": withAttached(draft, ps), "pictures": withPictures(draft, ps), "without": withoutPicture(draft, path),
				"withoutLast": withoutLastPicture(draft), "name": imageAttachmentName(mime, "42")}
		}
		return nil
	})
}
