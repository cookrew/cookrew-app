package app

import (
	"math"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"
)

// A new agent's name from its task (shared/agent-name.ts · nameFromPrompt),
// and where its card goes on the canvas (zoom/make-card.ts · nextSpot).

const (
	nameMax    = 20
	hanNameMax = 12
)

var (
	nameStop    = setOf("a an the to and or of for in on at by with from into about please pls can could would will you your i me my we us our it its this that these those is are was be do does why what how when where which who some all any just now then so up out let lets help")
	nameVerb    = setOf("fix add make write build update check look find run create implement refactor investigate debug review test deploy design research explain improve clean remove delete change move rename set get show read draft plan")
	leadAt      = regexp.MustCompile(`^\s*@\S+\s*`)
	firstL      = regexp.MustCompile(`\p{L}`)
	hanRe       = regexp.MustCompile(`\p{Han}`)
	hanRun      = regexp.MustCompile(`\p{Han}+`)
	hanLead     = regexp.MustCompile(`^(?:请你?|帮我|帮忙|麻烦你?|给我|我想|我要|咱们|我们|你(?:帮我|给我)?|可以|能不能|能否|然后|接着|先|现在|目前|当前|今天|刚刚|刚才|最近|这边|那里|这里|这两个|那两个|这个|那个|这些|那些|其实|就是|需要)+`)
	hanQuestion = regexp.MustCompile(`^(?:怎么|如何|为什么|为啥|是否|可不可以)+`)
	hanVerb     = regexp.MustCompile(`^(?:修复一下|修复|修一下|修好|修|改一下|改好|改|优化一下|优化|处理一下|处理|解决一下|解决|调查一下|调查|调研一下|调研|研究一下|研究|排查一下|排查|检查一下|检查|查一下|查|看一下|看看|看下|看|设计一下|设计|整合一下|整合|合并一下|合并|发一个|发一下|发布|发|做一个|做一下|做个|做|搞一下|搞|弄一下|弄|调一下|调整|升级|更新|重构|拆分|迁移|实现一下|实现|添加|增加|加一下|加个|加|删掉|删除|移除|测试一下|测试|部署|整理一下|整理|清理|编写|写|画|翻译|确认一下|确认|支持|完成|做完|让|把|将|给)+`)
	hanTail     = regexp.MustCompile(`(?:吧|呢|啊|呀|哦|嘛|哈|啦|了|的|一下|好吗|行吗|可以吗|好吧|谢谢|修好|做完|搞定|完成|处理掉)+$`)
	hanEmpty    = setOf("今天 现在 目前 当前 这个 那个 这里 那里 东西 一下 我们 咱们 什么 怎么 如何 为什么 是否")
	wordRe      = regexp.MustCompile(`[\p{L}\p{N}]+`)
)

func setOf(words string) map[string]bool {
	m := map[string]bool{}
	for _, w := range strings.Fields(words) {
		m[w] = true
	}
	return m
}

func u16len(s string) int { return len(utf16.Encode([]rune(s))) }

func titleWord(w string) string {
	r := []rune(w)
	if len(r) == 0 {
		return ""
	}
	return strings.ToUpper(string(r[0])) + strings.ToLower(string(r[1:]))
}

func hanName(text string) string {
	var clause string
	for _, part := range strings.FieldsFunc(text, func(r rune) bool {
		return strings.ContainsRune("，。！？；：、,.!?;:\n", r)
	}) {
		if hanRe.MatchString(part) {
			clause = strings.TrimSpace(part)
			break
		}
	}
	for i := 0; i < 6; i++ {
		cut := hanVerb.ReplaceAllString(hanQuestion.ReplaceAllString(hanLead.ReplaceAllString(clause, ""), ""), "")
		if cut == clause {
			break
		}
		clause = cut
	}
	for i := 0; i < 6; i++ {
		cut := hanTail.ReplaceAllString(clause, "")
		if cut == clause {
			break
		}
		clause = cut
	}
	han := []rune(strings.Join(hanRun.FindAllString(clause, -1), ""))
	var subject []rune
	for i, r := range han {
		if r == '的' && i > 0 && i+1 < len(han) && unicode.Is(unicode.Han, han[i-1]) && unicode.Is(unicode.Han, han[i+1]) {
			continue
		}
		subject = append(subject, r)
	}
	name := strings.TrimLeft(string(subject), "的了着")
	subject = []rune(name)
	if len(subject) < 2 || hanEmpty[name] {
		return ""
	}
	if len(subject) <= hanNameMax {
		return name
	}
	for i, r := range subject {
		if strings.ContainsRune("和与及跟或", r) {
			if u16len(string(subject[:i])) >= 2 {
				subject = subject[:i]
			}
			break
		}
	}
	return hanTail.ReplaceAllString(string(subject[:min(len(subject), hanNameMax)]), "")
}

// NameFromPrompt is agent-name.ts · nameFromPrompt.
func NameFromPrompt(prompt string) string {
	text := strings.TrimSpace(leadAt.ReplaceAllString(prompt, ""))
	first := firstL.FindString(text)
	if first == "" {
		return "Agent"
	}
	var name string
	if hanRe.MatchString(first) {
		if name = hanName(text); name == "" {
			return "Sous"
		}
	} else {
		var words []string
		for _, w := range wordRe.FindAllString(text, -1) {
			if w = strings.ToLower(w); !nameStop[w] {
				words = append(words, w)
			}
		}
		subject := words
		if len(words) > 1 && nameVerb[words[0]] {
			subject = words[1:]
		}
		for _, w := range subject[:min(2, len(subject))] {
			next := titleWord(w)
			if name != "" {
				next = name + " " + next
			}
			if u16len(next) > nameMax {
				break
			}
			name = next
		}
		if name == "" && len(subject) > 0 {
			t := utf16.Encode([]rune(titleWord(subject[0])))
			name = string(utf16.Decode(t[:min(len(t), nameMax)]))
		}
	}
	if name == "" {
		return "Agent"
	}
	return name
}

// nextSpot is make-card.ts · nextSpot: right of everything, on the 40 grid.
func nextSpot(cards []Card) (float64, float64) {
	if len(cards) == 0 {
		return 0, 0
	}
	right, top := math.Inf(-1), math.Inf(1)
	for _, n := range cards {
		right = math.Max(right, float64(n.Position.X+n.Size.Width))
		top = math.Min(top, float64(n.Position.Y))
	}
	return math.Ceil((right+40)/40) * 40, math.Max(0, math.Ceil(top/40)*40)
}
