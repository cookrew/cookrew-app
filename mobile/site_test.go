package main

import "testing"

// The app sets a page's whole site's cookies, as the Mac sends them (card-signin.ts · siteOf).
func TestCookieForSite(t *testing.T) {
	for _, c := range []struct {
		host, domain string
		want         bool
	}{
		{"signin.aliyun.com", "console.aliyun.com", true},
		{"signin.aliyun.com", ".aliyun.com", true},
		{"signin.aliyun.com", "aliyun.com.evil.io", false},
		{"www.taobao.com.cn", ".taobao.com.cn", true},
		{"www.taobao.com.cn", ".tmall.com.cn", false},
		{"127.0.0.1", "127.0.0.1", true},
	} {
		if got := cookieFor(c.host, c.domain); got != c.want {
			t.Errorf("cookieFor(%q, %q) = %v", c.host, c.domain, got)
		}
	}
}
