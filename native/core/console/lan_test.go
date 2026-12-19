package console

import "testing"

func TestLanTokenIn(t *testing.T) {
	tok := "abcdefghijklmnopqrstuvwxyz012345"
	cases := []struct{ search, hash, want string }{
		{"?token=" + tok, "", tok},
		{"", "#pair=" + tok, tok},
		{"?x=1&token=" + tok, "", tok},
		{"?token=short", "", ""},
		{"?token=" + tok + "%3Cscript", "", ""},
		{"", "#/route", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		if got := LanTokenIn(c.search, c.hash); got != c.want {
			t.Errorf("LanTokenIn(%q, %q) = %q, want %q", c.search, c.hash, got, c.want)
		}
	}
}

func TestWithoutLanToken(t *testing.T) {
	cases := []struct{ path, search, hash, want string }{
		{"/", "?token=abc", "", "/"},
		{"/ws", "?renderer=x&token=abc", "", "/ws?renderer=x"},
		{"/", "", "#pair=abc", "/"},
		{"/", "?a=1", "#pair=abc&b=2", "/?a=1#b=2"},
	}
	for _, c := range cases {
		if got := WithoutLanToken(c.path, c.search, c.hash); got != c.want {
			t.Errorf("WithoutLanToken(%q, %q, %q) = %q, want %q", c.path, c.search, c.hash, got, c.want)
		}
	}
}

func TestLanSlug(t *testing.T) {
	for raw, want := range map[string]string{"": "", "playground": "playground", "my-ws-2": "my-ws-2", "../x": "", "A": "", "-x": ""} {
		if got := LanSlug(raw); got != want {
			t.Errorf("LanSlug(%q) = %q, want %q", raw, got, want)
		}
	}
}
