package app

import (
	"regexp"
	"strings"
	"unicode/utf16"
)

// A Chinese prompt's name (shared/agent-name.ts · hanName): the subject of its
// first clause, with the politeness, the pointing and the how-to verb dropped
// from its front and what is said after the task from its end, 2 to 12
// characters. "" when no subject is left (the caller wears hanFallback).

const (
	hanNameMax  = 12
	hanNameMin  = 2
	hanFallback = "Sous"
)

var (
	hanClauseCut = regexp.MustCompile(`[，。！？；：、,.!?;:\n]+`)
	hanLead      = regexp.MustCompile(`^(?:请你?|帮我|帮忙|麻烦你?|给我|我想|我要|咱们|我们|你(?:帮我|给我)?|可以|能不能|能否|然后|接着|先|现在|目前|当前|今天|刚刚|刚才|最近|这边|那里|这里|这两个|那两个|这个|那个|这些|那些|其实|就是|需要|只需|只要|只|仅)+`)
	hanQuestion  = regexp.MustCompile(`^(?:怎么|如何|为什么|为啥|是否|可不可以)+`)
	hanVerbs     = regexp.MustCompile(`^(?:修复一下|修复|修一下|修好|修|改一下|改好|改|优化一下|优化|处理一下|处理|解决一下|解决|调查一下|调查|调研一下|调研|研究一下|研究|排查一下|排查|检查一下|检查|查一下|查|看一下|看看|看下|看|设计一下|设计|整合一下|整合|合并一下|合并|发一个|发一下|发布|发|做一个|做一下|做个|做|搞一下|搞|弄一下|弄|调一下|调整|升级|更新|重构|拆分|迁移|实现一下|实现|添加|增加|加一下|加个|加|删掉|删除|移除|测试一下|测试|部署|整理一下|整理|清理|编写|写|画|翻译|确认一下|确认|支持|完成|做完|回复一下|回复|回答|让|把|将|给)+`)
	hanTail      = regexp.MustCompile(`(?:吧|呢|啊|呀|哦|嘛|哈|啦|了|的|一下|好吗|行吗|可以吗|好吧|谢谢|修好|做完|搞定|完成|处理掉)+$`)
	hanFront     = regexp.MustCompile(`^[的了着]+`)
	hanConjunct  = regexp.MustCompile(`[和与及跟或]`)
	hanEmpty     = setOf("今天 现在 目前 当前 这个 那个 这里 那里 东西 一下 我们 咱们 什么 怎么 如何 为什么 是否")
)

// hanClause is the first clause with any Han in it; the rest is detail.
func hanClause(text string) string {
	for _, part := range hanClauseCut.Split(text, -1) {
		if part = strings.TrimSpace(part); hanRe.MatchString(part) {
			return part
		}
	}
	return ""
}

// hanStrip applies cut until the clause no longer changes, six times at most.
func hanStrip(clause string, cut func(string) string) string {
	for range 6 {
		next := cut(clause)
		if next == clause {
			break
		}
		clause = next
	}
	return clause
}

func hanName(text string) string {
	clause := hanClause(text)
	if clause == "" {
		return ""
	}
	clause = hanStrip(clause, func(s string) string {
		s = hanLead.ReplaceAllString(s, "")
		s = hanQuestion.ReplaceAllString(s, "")
		return hanVerbs.ReplaceAllString(s, "")
	})
	clause = hanStrip(clause, func(s string) string { return hanTail.ReplaceAllString(s, "") })
	// A title drops its connective 的 (登录页的跳转 → 登录页跳转): every 的 with Han on both sides.
	run := []rune(strings.Join(hanRun.FindAllString(clause, -1), ""))
	kept := make([]rune, 0, len(run))
	for i, r := range run {
		if r == '的' && i > 0 && i < len(run)-1 {
			continue
		}
		kept = append(kept, r)
	}
	han := hanFront.ReplaceAllString(string(kept), "")
	n := len([]rune(han))
	if n < hanNameMin || hanEmpty[han] {
		return ""
	}
	if n <= hanNameMax {
		return han
	}
	// Too long: prefer a conjunction's edge to a mid-word cut (UTF-16 offsets, as String.search).
	head := han
	if loc := hanConjunct.FindStringIndex(han); loc != nil {
		if at := u16len(han[:loc[0]]); at >= hanNameMin {
			head = string(utf16.Decode(utf16.Encode([]rune(han))[:at]))
		}
	}
	hr := []rune(head)
	return hanTail.ReplaceAllString(string(hr[:min(len(hr), hanNameMax)]), "")
}
