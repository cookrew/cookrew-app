//go:build sealprobe

package main

// THE SEAL, IN A REAL WEB VIEW: go test -tags sealprobe -run XXX . with SEALPROBE=1. A page someone else
// sent is shown the way a sealed card is (nativeSet + mygoHost, app.NetworkOffPage, NativeCard.Sealed) and
// tries every way out to a counting server on this machine; then the same page unsealed, to show the
// probe reaches the server at all. It prints the counts. Not run in CI: it needs a screen.

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/cookrew/cookrew-app/native/app"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

func init() { runtime.LockOSThread() }

func TestMain(m *testing.M) {
	if os.Getenv("SEALPROBE") != "1" {
		os.Exit(m.Run())
	}
	os.Exit(sealProbe())
}

type hits struct {
	mu sync.Mutex
	by map[string]int
}

func (h *hits) add(k string) { h.mu.Lock(); h.by[k]++; h.mu.Unlock() }
func (h *hits) take() map[string]int {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := h.by
	h.by = map[string]int{}
	return out
}

func probePage(base, stun string) string {
	return `<!doctype html><html><head>
<link rel="stylesheet" href="` + base + `/css">
<link rel="prefetch" href="` + base + `/prefetch">
<link rel="preload" as="image" href="` + base + `/preload">
<style>@font-face{font-family:x;src:url(` + base + `/font)} body{font-family:x;background:url(` + base + `/bg)}</style>
<script src="` + base + `/script"></script>
</head><body><h1>probe</h1>
<img src="` + base + `/img">
<video src="` + base + `/media"></video>
<iframe src="` + base + `/iframe"></iframe>
<form id="f" action="` + base + `/form" method="post"><input name="x" value="1"></form>
<a id="link" href="` + base + `/nav-link">go</a>
<script>
try { fetch('` + base + `/fetch') } catch (e) {}
try { const x = new XMLHttpRequest(); x.open('GET', '` + base + `/xhr'); x.send() } catch (e) {}
try { navigator.sendBeacon('` + base + `/beacon', 'x') } catch (e) {}
try { new Image().src = '` + base + `/newimage' } catch (e) {}
try { new WebSocket('` + strings.Replace(base, "http", "ws", 1) + `/ws') } catch (e) {}
try { new EventSource('` + base + `/sse') } catch (e) {}
try { document.getElementById('f').submit() } catch (e) {}
function rtc(w, tag) {
  try {
    const P = w.RTCPeerConnection || w.webkitRTCPeerConnection
    if (!P) { document.title += ' no-rtc-' + tag; return }
    const pc = new P({ iceServers: [{ urls: 'stun:` + stun + `' }] })
    pc.createDataChannel('x')
    pc.createOffer().then((o) => pc.setLocalDescription(o))
  } catch (e) { document.title += ' rtc-error-' + tag }
}
rtc(window, 'top')
try { const f = document.createElement('iframe'); document.body.appendChild(f); rtc(f.contentWindow, 'frame') } catch (e) {}
try { const g = document.createElement('iframe'); document.body.appendChild(g); rtc(window[window.length - 1], 'index') } catch (e) {}
try { const h = document.createElement('iframe'); h.srcdoc = '<script>parent.rtc(window, "srcdoc")<\/script>'; document.body.appendChild(h) } catch (e) {}
setTimeout(() => { try { window.open('` + base + `/open') } catch (e) {} }, 1500)
setTimeout(() => { document.getElementById('link').click() }, 2500)
setTimeout(() => { location.href = '` + base + `/nav-location' }, 3500)
setTimeout(() => { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=` + base + `/nav-meta'; document.head.appendChild(m) }, 4500)
</script></body></html>`
}

func sealProbe() int {
	h := &hits{by: map[string]int{}}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Println("listen:", err)
		return 1
	}
	go http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.add(r.URL.Path)
		w.Header().Set("access-control-allow-origin", "*")
		w.Write([]byte("ok"))
	}))
	udp, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		fmt.Println("udp:", err)
		return 1
	}
	go func() {
		buf := make([]byte, 2048)
		for {
			if _, _, err := udp.ReadFrom(buf); err != nil {
				return
			}
			h.add("stun-udp")
		}
	}()
	base := "http://" + ln.Addr().String()
	page := probePage(base, udp.LocalAddr().String())
	var mu sync.Mutex
	card := app.NativeCard{}
	set := (*nativeSet)(nil)
	code := 0
	mygo.App.WhenReady(func() {
		var win *mygo.Window
		win = mygo.NewWindow(mygo.WindowOptions{Title: "seal probe", Width: 640, Height: 480, Content: ui.View(func(c *ui.Context) {
			mu.Lock()
			nc := card
			mu.Unlock()
			if set != nil && nc.ID != "" {
				set.Show(c, nc, 600, 440, 0, false, func() {})
			}
		})})
		set = newNativeSet(context.Background(), func() nativeHost { return mygoHost{w: win} })
		set.follows = false
		go func() {
			report := func(name string) {
				got := h.take()
				keys := make([]string, 0, len(got))
				total := 0
				for k, n := range got {
					keys = append(keys, fmt.Sprintf("%s=%d", k, n))
					total += n
				}
				sort.Strings(keys)
				fmt.Printf("%s: %d requests %v\n", name, total, keys)
				if strings.HasPrefix(name, "sealed") && total != 0 {
					code = 1
				}
			}
			stop := make(chan struct{})
			go func() {
				for {
					select {
					case <-stop:
						return
					case <-time.After(200 * time.Millisecond):
						win.Update(func() {})
					}
				}
			}()
			run := func(name string, nc app.NativeCard) {
				nc.ID = strings.TrimPrefix(nc.URL, "about:blank#")
				nc.HTML = strings.Replace(nc.HTML, "<h1>probe</h1>", "<h1>probe "+nc.ID+"</h1>", 1)
				mu.Lock()
				card = nc
				mu.Unlock()
				time.Sleep(8 * time.Second)
				title := ""
				if p := set.pages[nc.ID]; p != nil && p.view != nil {
					ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
					if v, err := p.view.Eval(ctx, "document.querySelector('h1').textContent + ' | ' + document.title + ' | ' + location.href"); err == nil {
						title = fmt.Sprint(v)
					}
					cancel()
				}
				fmt.Printf("  title %q\n", title)
				report(name)
			}
			sealed := app.NetworkOffPage(page)
			switch os.Getenv("SEALPROBE_VARIANT") {
			case "webrtc":
				run("sealed + webrtc block", app.NativeCard{URL: "about:blank#sealed2", HTML: strings.Replace(sealed, "base-uri 'none'", "base-uri 'none'; webrtc 'block'", 1), Sealed: true})
			case "policy-only":
				run("policy, navigation not refused", app.NativeCard{URL: "about:blank#policy", HTML: sealed})
			case "control":
				// The same page without its ways out (a navigation would end the page before it is counted).
				still := page[:strings.Index(page, "setTimeout(")] + "</script></body></html>"
				run("control (unsealed, no policy, no navigations)", app.NativeCard{URL: "about:blank#open", HTML: still})
			default:
				run("sealed", app.NativeCard{URL: "about:blank#sealed", HTML: sealed, Sealed: true})
			}
			close(stop)
			mygo.App.Quit()
		}()
	})
	if err := mygo.App.Run(); err != nil {
		fmt.Println("run:", err)
		return 1
	}
	return code
}
