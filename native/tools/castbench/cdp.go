package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/websocket"
)

// A bare CDP client: one page target, calls and events.

type cdpEvent struct {
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
	at     time.Time
}

type cdp struct {
	ws      *websocket.Conn
	mu      sync.Mutex
	next    int
	pending map[int]chan cdpReply
	events  chan cdpEvent
}

type cdpReply struct {
	Result json.RawMessage
	Err    error
}

func dialCDP(url string) (*cdp, error) {
	cfg, err := websocket.NewConfig(url, "http://127.0.0.1/")
	if err != nil {
		return nil, err
	}
	ws, err := websocket.DialConfig(cfg)
	if err != nil {
		return nil, err
	}
	ws.MaxPayloadBytes = 256 << 20
	c := &cdp{ws: ws, pending: map[int]chan cdpReply{}, events: make(chan cdpEvent, 4096)}
	go c.read()
	return c, nil
}

func (c *cdp) read() {
	for {
		var raw []byte
		if err := websocket.Message.Receive(c.ws, &raw); err != nil {
			close(c.events)
			return
		}
		at := time.Now()
		var m struct {
			ID     int             `json:"id"`
			Result json.RawMessage `json:"result"`
			Error  *struct {
				Message string `json:"message"`
			} `json:"error"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		if m.Method != "" {
			c.events <- cdpEvent{Method: m.Method, Params: m.Params, at: at}
			continue
		}
		c.mu.Lock()
		ch := c.pending[m.ID]
		delete(c.pending, m.ID)
		c.mu.Unlock()
		if ch == nil {
			continue
		}
		if m.Error != nil {
			ch <- cdpReply{Err: fmt.Errorf("%s", m.Error.Message)}
		} else {
			ch <- cdpReply{Result: m.Result}
		}
	}
}

func (c *cdp) call(method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	c.next++
	id := c.next
	ch := make(chan cdpReply, 1)
	c.pending[id] = ch
	c.mu.Unlock()
	if params == nil {
		params = map[string]any{}
	}
	b, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if err := websocket.Message.Send(c.ws, string(b)); err != nil {
		return nil, err
	}
	select {
	case r := <-ch:
		return r.Result, r.Err
	case <-time.After(20 * time.Second):
		return nil, fmt.Errorf("%s timed out", method)
	}
}

// send fires a call without waiting for its answer (input, acks).
func (c *cdp) send(method string, params any) {
	go func() { _, _ = c.call(method, params) }()
}

// launchChrome starts Chrome with the card's own flags (headless-chrome.ts ·
// headlessLaunchArgs) on a throwaway profile, and returns the page target's socket.
func launchChrome(chrome, profile, url string, w, h int) (*exec.Cmd, string, error) {
	args := []string{
		"--headless=new", "--user-data-dir=" + profile, "--remote-debugging-port=0",
		fmt.Sprintf("--window-size=%d,%d", w, h), "--no-first-run", "--no-default-browser-check",
		"--disable-background-networking", "--disable-component-update", "--disable-sync",
		"--disable-features=Translate,OptimizationHints,OptimizationGuideModelDownloading,OptimizationTargetPrediction,OnDeviceModel,OnDeviceModelService",
		"--disable-blink-features=AutomationControlled", "--allow-browser-signin=false",
		"--force-device-scale-factor=3", "--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding", "--disable-background-timer-throttling",
		"--use-mock-keychain",
		// The bench's socket says an Origin (x/net/websocket always does); the daemon's says none.
		"--remote-allow-origins=*", url,
	}
	cmd := exec.Command(chrome, args...)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, "", err
	}
	if err := cmd.Start(); err != nil {
		return nil, "", err
	}
	port := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			line := sc.Text()
			if i := strings.Index(line, "ws://127.0.0.1:"); i >= 0 {
				rest := line[i+len("ws://127.0.0.1:"):]
				port <- rest[:strings.Index(rest, "/")]
			}
		}
	}()
	var p string
	select {
	case p = <-port:
	case <-time.After(20 * time.Second):
		_ = cmd.Process.Kill()
		return nil, "", fmt.Errorf("chrome did not say its port")
	}
	for i := 0; i < 50; i++ {
		resp, err := http.Get("http://127.0.0.1:" + p + "/json/list")
		if err == nil {
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			var targets []struct {
				Type string `json:"type"`
				WS   string `json:"webSocketDebuggerUrl"`
			}
			_ = json.Unmarshal(body, &targets)
			for _, t := range targets {
				if t.Type == "page" {
					return cmd, t.WS, nil
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	return nil, "", fmt.Errorf("no page target")
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "castbench:", err)
		os.Exit(1)
	}
}
