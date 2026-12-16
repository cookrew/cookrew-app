package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"math/rand/v2"
	"os/exec"
	"strings"
	"testing"
)

func TestNameFromPromptChinese(t *testing.T) {
	for _, tc := range []struct{ prompt, want string }{
		{"请 a", "Sous"},
		{"修复一下", "Sous"},
		{"帮我把登录页的跳转修好", "登录页跳转"},
		{"请调研一下herdr的取名功能", "取名功能"},
		{"修复一下手机端拖拽卡顿", "手机端拖拽卡顿"},
		{"修复一下手机端键盘遮挡输入框和提交按钮的问题", "手机端键盘遮挡输入框"},
		{"请修复登录，之后检查页面", "登录"},
		{"fix the login bug", "Login Bug"},
		{"!!!", "Agent"},
	} {
		t.Run(tc.prompt, func(t *testing.T) {
			if got := NameFromPrompt(tc.prompt); got != tc.want {
				t.Errorf("got %q want %q", got, tc.want)
			}
		})
	}
}

func TestNameFromPromptMatchesRenderer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	bits := []string{"fix", "the", "login", "bug", "Write", "a", "README", "for", "this", "folder", "@Reviewer", "请", "帮我", "修复登录页面的问题", "explain", "what", "is", "in", "here", "2026", "supercalifragilistic", "documentation", "Ünïcode", "🍳", "!!", "  ", "deploy", "api"}
	r := rand.New(rand.NewPCG(4, 4))
	qs := []string{
		"请 a", "修复一下", "帮我把登录页的跳转修好", "请调研一下herdr的取名功能",
		"修复一下手机端拖拽卡顿", "修复一下手机端键盘遮挡输入框和提交按钮的问题",
		"请修复登录，之后检查页面", "现在，帮我看看手机键盘遮挡输入框",
		"请你帮我现在修一下这个页面的的标题", "请修复𠀀和登录页面的问题及其他错误",
	}
	for i := 0; i < 1500; i++ {
		var p []string
		for k := r.IntN(7); k >= 0; k-- {
			p = append(p, bits[r.IntN(len(bits))])
		}
		qs = append(qs, strings.Join(p, []string{" ", "", ", "}[r.IntN(3)]))
	}
	var in bytes.Buffer
	for _, q := range qs {
		b, _ := json.Marshal(q)
		in.Write(append(b, '\n'))
	}
	cmd := exec.Command("node", "../parity/oracle/agent-name.mjs")
	cmd.Stdin = &in
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for i := 0; sc.Scan(); i++ {
		var want string
		json.Unmarshal(sc.Bytes(), &want)
		if got := NameFromPrompt(qs[i]); got != want {
			t.Fatalf("%q: got %q want %q", qs[i], got, want)
		}
	}
}
