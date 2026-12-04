//go:build !js

package crash

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/getsentry/sentry-go"
)

const home = "/Users/alice"

// The same cases src/shared/crash-redact.ts is held to.
func TestRedactMatchesTheSharedCases(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "tests", "fixtures", "crash-redact-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fx struct {
		Home  string `json:"home"`
		Cases []struct{ Name, In, Out string }
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatal(err)
	}
	if len(fx.Cases) < 15 {
		t.Fatalf("only %d cases", len(fx.Cases))
	}
	for _, c := range fx.Cases {
		if got := Redact(c.In, fx.Home); got != c.Out {
			t.Errorf("%s:\n in  %q\n got %q\n want %q", c.Name, c.In, got, c.Out)
		}
	}
}

func newCapturer(t *testing.T) *Capturer {
	t.Helper()
	return &Capturer{Store: &Store{Dir: filepath.Join(t.TempDir(), DirName)}, Home: home, Version: "0.7.1", Shell: "mygo", OSVersion: "15.1"}
}

// A server that fails the test if anything reaches it: SENTRY_DSN points the SDK at it.
func noUpload(t *testing.T) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	t.Cleanup(func() {
		srv.Close()
		if n := hits.Load(); n > 0 {
			t.Errorf("the SDK uploaded %d time(s)", n)
		}
	})
	t.Setenv("SENTRY_DSN", strings.Replace(srv.URL, "http://", "http://public@", 1)+"/1")
}

func TestBeforeSendWritesARedactedReportAndNothingLeaves(t *testing.T) {
	noUpload(t)
	c := newCapturer(t)
	id := c.Message(KindDaemonExit, "cookrewd at /Users/alice/x for alice@example.com sk-ant-api03-AbCdEfGhIjKlMnOp", sentry.LevelFatal,
		[]Attachment{{Filename: "cookrewd-log.txt", Text: "GET https://api.cookrew.dev/v1/x?token=abc\nopen /Users/alice/.cookrew"}})
	if len(id) != 32 {
		t.Fatalf("id %q", id)
	}
	raw, _ := os.ReadFile(filepath.Join(c.Store.Dir, id+".json"))
	host, _ := os.Hostname()
	for _, leak := range []string{"/Users/alice", "alice@example.com", "sk-ant-", "token=abc", `"server_name"`} {
		if bytes.Contains(raw, []byte(leak)) {
			t.Errorf("report carries %q", leak)
		}
	}
	if host != "" && bytes.Contains(raw, []byte(host)) {
		t.Errorf("report carries the hostname %q", host)
	}
	r, err := c.Store.Load(id)
	if err != nil {
		t.Fatal(err)
	}
	var ev map[string]any
	json.Unmarshal(r.Event, &ev)
	tags := ev["tags"].(map[string]any)
	if ev["release"] != "cookrew@0.7.1" || ev["environment"] != "mygo" || ev["level"] != "fatal" || ev["platform"] != "go" || tags["kind"] != KindDaemonExit {
		t.Errorf("event %v", ev)
	}
	if os := ev["contexts"].(map[string]any)["os"].(map[string]any); os["version"] != "15.1" {
		t.Errorf("os %v", os)
	}
	if r.Attachments[0].Text != "GET https://api.cookrew.dev/v1/x?[query]\nopen ~/.cookrew" {
		t.Errorf("attachment %q", r.Attachments[0].Text)
	}
}

func TestRecoverWritesThePanicWithItsFrames(t *testing.T) {
	noUpload(t)
	c := newCapturer(t)
	var id string
	func() {
		defer func() { id = c.Recover(recover()) }()
		var m map[string]int
		m["boom"] = 1 // a real runtime panic
	}()
	r, err := c.Store.Load(id)
	if err != nil {
		t.Fatal(err)
	}
	if r.Kind != KindGoPanic {
		t.Errorf("kind %s", r.Kind)
	}
	s := string(r.Event)
	if !strings.Contains(s, "assignment to entry in nil map") || !strings.Contains(s, "TestRecoverWritesThePanicWithItsFrames") {
		t.Errorf("event lacks the panic or its frames: %.600s", s)
	}
	if _, err := os.Stat(filepath.Join(c.Store.Dir, recoveredFile)); err != nil {
		t.Errorf("recovered.json not noted: %v", err)
	}
}

func TestArmFindsAnUncleanExitAndANormalQuitLeavesNone(t *testing.T) {
	c := newCapturer(t)
	if found := c.Arm(); len(found) != 0 {
		t.Fatalf("first run found %v", found)
	}
	// The process "dies": no Disarm. The next run finds it.
	next := &Capturer{Store: c.Store, Home: home, Version: "0.7.1", OSVersion: "15.1"}
	found := next.Arm()
	if len(found) != 1 {
		t.Fatalf("found %v", found)
	}
	if r, _ := next.Store.Load(found[0]); r.Kind != KindUncleanExit {
		t.Errorf("kind %s", r.Kind)
	}
	next.Disarm()
	third := &Capturer{Store: c.Store, Home: home, Version: "0.7.1", OSVersion: "15.1"}
	if found := third.Arm(); len(found) != 0 {
		t.Errorf("a normal quit was reported: %v", found)
	}
	third.Disarm()
}

func TestArmFindsTheRecoveredReport(t *testing.T) {
	c := newCapturer(t)
	var id string
	func() {
		defer func() { id = c.Recover(recover()) }()
		panic("boom at /Users/alice/x")
	}()
	os.WriteFile(filepath.Join(c.Store.Dir, panicFile), []byte("panic: boom at /Users/alice/x\n\ngoroutine 1 [running]:\nmain.main()"), 0o600)
	found := c.Arm()
	defer c.Disarm()
	if len(found) != 1 || found[0] != id {
		t.Fatalf("found %v, want the recovered %s", found, id)
	}
	r, _ := c.Store.Load(id)
	if len(r.Attachments) != 1 || r.Attachments[0].Filename != "go-crash.txt" || !strings.Contains(r.Attachments[0].Text, "goroutine") {
		t.Errorf("attachments %+v", r.Attachments)
	}
	if len(c.Store.Pending()) != 1 {
		t.Errorf("a second report was made: %d", len(c.Store.Pending()))
	}
}

// A worker panic leaves the running marker. Only a panic recovered in main can attach a dump.
func TestAPanicInAnotherGoroutineIsFoundAtTheNextStart(t *testing.T) {
	if dir := os.Getenv("CRASH_HELPER_DIR"); dir != "" {
		c := &Capturer{Store: &Store{Dir: dir}, Version: "0.7.1"}
		c.Arm()
		done := make(chan struct{})
		go func() {
			defer close(done)
			panic("worker exploded")
		}()
		<-done
		return
	}
	dir := filepath.Join(t.TempDir(), DirName)
	cmd := exec.Command(os.Args[0], "-test.run=^TestAPanicInAnotherGoroutineIsFoundAtTheNextStart$")
	cmd.Env = append(os.Environ(), "CRASH_HELPER_DIR="+dir)
	out, err := cmd.CombinedOutput()
	if err == nil || !strings.Contains(string(out), "worker exploded") {
		t.Fatalf("the helper did not panic: %v\n%s", err, out)
	}
	c := &Capturer{Store: &Store{Dir: dir}, Home: home, Version: "0.7.1", OSVersion: "15.1"}
	found := c.Arm()
	defer c.Disarm()
	if len(found) != 1 {
		t.Fatalf("found %v", found)
	}
	r, _ := c.Store.Load(found[0])
	if r.Kind != KindUncleanExit || len(r.Attachments) != 0 {
		t.Errorf("report %s %.300s", r.Kind, r.Event)
	}
	if _, err := os.Stat(filepath.Join(dir, panicFile)); !os.IsNotExist(err) {
		t.Fatalf("raw panic output was written: %v", err)
	}
}

func TestDaemonExitJoinsTheDaemonsOwnReport(t *testing.T) {
	c := newCapturer(t)
	c.Now = func() time.Time { return time.Date(2026, 12, 2, 13, 0, 0, 0, time.UTC) }
	js := Report{Schema: 1, ID: strings.Repeat("a", 32), Kind: KindJSException, CreatedAt: "2026-12-02T12:59:30.000Z", PID: 777,
		Event: json.RawMessage(`{"event_id":"` + strings.Repeat("a", 32) + `","tags":{"kind":"js-exception"}}`), Attachments: []Attachment{}}
	if err := c.Store.Write(js); err != nil {
		t.Fatal(err)
	}
	if id := c.DaemonExit(777, 1, "", "line one\nopen /Users/alice/y"); id != js.ID {
		t.Fatalf("joined %s, want %s", id, js.ID)
	}
	r, _ := c.Store.Load(js.ID)
	var joined struct {
		Tags map[string]string `json:"tags"`
	}
	json.Unmarshal(r.Event, &joined)
	if joined.Tags["exit"] != "exit code 1" || len(r.Attachments) != 1 || r.Attachments[0].Text != "[log line omitted]\n[log line omitted]" {
		t.Errorf("joined report %s %+v", r.Event, r.Attachments)
	}
	// Another pid (or none of its own): a report of the exit itself.
	id := c.DaemonExit(888, 0, "killed", "bye")
	if id == js.ID || id == "" {
		t.Fatalf("id %q", id)
	}
	r, _ = c.Store.Load(id)
	if r.Kind != KindDaemonExit || !strings.Contains(string(r.Event), "cookrewd quit unexpectedly (signal killed)") {
		t.Errorf("%s %s", r.Kind, r.Event)
	}
	// Its exit is a tag too, as on a joined report: the public issue's title says it.
	var exited struct {
		Tags map[string]string `json:"tags"`
	}
	json.Unmarshal(r.Event, &exited)
	if exited.Tags["exit"] != "signal killed" || exited.Tags["kind"] != KindDaemonExit {
		t.Errorf("tags %v", exited.Tags)
	}
}

func TestParseDSN(t *testing.T) {
	d, err := ParseDSN("https://abc123@crash.cookrew.dev/4")
	if err != nil || d.Endpoint != "https://crash.cookrew.dev/api/4/envelope/" || d.PublicKey != "abc123" {
		t.Errorf("%+v %v", d, err)
	}
	d, err = ParseDSN("http://k@127.0.0.1:9000/sub/path/12")
	if err != nil || d.Endpoint != "http://127.0.0.1:9000/sub/path/api/12/envelope/" {
		t.Errorf("%+v %v", d, err)
	}
	for _, bad := range []string{"", "   ", "https://crash.cookrew.dev/4", "ftp://k@h/1", "https://k@h/", "not a url"} {
		if _, err := ParseDSN(bad); err == nil {
			t.Errorf("%q parsed", bad)
		}
	}
}

// A fake Sentry: the envelope's event, attachments and user_report, as the protocol has them.
func TestSendPostsOneEnvelopeWithTheFeedbackJoined(t *testing.T) {
	var got struct {
		auth, ctype string
		lines       []string
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/4/envelope/" {
			http.NotFound(w, r)
			return
		}
		got.auth, got.ctype = r.Header.Get("X-Sentry-Auth"), r.Header.Get("Content-Type")
		body, _ := io.ReadAll(r.Body)
		sc := bufio.NewScanner(bytes.NewReader(body))
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		for sc.Scan() {
			got.lines = append(got.lines, sc.Text())
		}
		w.Write([]byte(`{"id":"x"}`))
	}))
	defer srv.Close()
	dsn, _ := ParseDSN(strings.Replace(srv.URL, "http://", "http://pubkey@", 1) + "/4")
	id := strings.Repeat("b", 32)
	r := Report{ID: id, Event: json.RawMessage(`{"event_id":"` + id + `"}`), Attachments: []Attachment{{Filename: "go-crash.txt", ContentType: "text/plain", Text: "panic: x"}}}
	o := Prepare(r, "  I opened /Users/alice/proj and mailed bob@example.com  ", home)
	if err := Send(context.Background(), nil, dsn, id, o, "0.7.1"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got.auth, "sentry_key=pubkey") || !strings.Contains(got.auth, "sentry_version=7") || got.ctype != "application/x-sentry-envelope" {
		t.Errorf("headers %q %q", got.auth, got.ctype)
	}
	if len(got.lines) != 7 {
		t.Fatalf("envelope lines %d: %q", len(got.lines), got.lines)
	}
	var head map[string]string
	json.Unmarshal([]byte(got.lines[0]), &head)
	if head["event_id"] != id || head["dsn"] != dsn.Raw {
		t.Errorf("head %v", head)
	}
	for i, want := range []string{`"type":"event"`, `"type":"attachment"`, `"type":"user_report"`} {
		if !strings.Contains(got.lines[1+2*i], want) {
			t.Errorf("item %d header %q", i, got.lines[1+2*i])
		}
	}
	var fb userReport
	json.Unmarshal([]byte(got.lines[6]), &fb)
	if fb.EventID != id || fb.Comments != "I opened ~/proj and mailed [email]" || fb.Email != "" {
		t.Errorf("feedback %+v", fb)
	}
	// What VIEW REPORT shows is what went.
	if p := o.Preview(); !strings.Contains(p, "I opened ~/proj") || !strings.Contains(p, "go-crash.txt") {
		t.Errorf("preview %s", p)
	}
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(429) })
	if err := Send(context.Background(), nil, dsn, id, o, "0.7.1"); err == nil {
		t.Error("a 429 was taken for sent")
	}
}

// GlitchTip 7 drops envelope attachment items (its ingest lists "attachment" as
// ignored), so the daemon's log tail and a Go stack ride in the event's extra too.
func TestEnvelopeCarriesAttachmentsInTheEventForGlitchTip(t *testing.T) {
	id := strings.Repeat("c", 32)
	o := Outgoing{
		Event:       json.RawMessage(`{"event_id":"` + id + `","extra":{"kept":1},"level":"fatal"}`),
		Attachments: []Attachment{{Filename: "cookrewd-log.txt", Text: "line 1\nline 2"}, {Filename: "go-crash.txt", Text: "panic: x"}},
	}
	dsn, err := ParseDSN("https://pubkey@crash.example/4")
	if err != nil {
		t.Fatal(err)
	}
	envelope := string(o.Envelope(id, dsn, time.Unix(0, 0)))
	var event struct {
		EventID string         `json:"event_id"`
		Level   string         `json:"level"`
		Extra   map[string]any `json:"extra"`
	}
	if err := json.Unmarshal([]byte(strings.Split(envelope, "\n")[2]), &event); err != nil {
		t.Fatal(err)
	}
	if event.EventID != id || event.Level != "fatal" || event.Extra["kept"] != float64(1) ||
		event.Extra["attachment: cookrewd-log.txt"] != "line 1\nline 2" || event.Extra["attachment: go-crash.txt"] != "panic: x" {
		t.Errorf("event %+v", event)
	}
	// The attachment items stay, for a Sentry.
	if n := strings.Count(envelope, `"type":"attachment"`); n != 2 {
		t.Errorf("attachment items %d", n)
	}
	// An event that is not a JSON object goes as it was.
	odd := Outgoing{Event: json.RawMessage(`[1]`), Attachments: o.Attachments}
	if got := strings.Split(string(odd.Envelope(id, dsn, time.Unix(0, 0))), "\n")[2]; got != `[1]` {
		t.Errorf("odd event %q", got)
	}
}

func TestStoreModesSentAndTrim(t *testing.T) {
	s := &Store{Dir: filepath.Join(t.TempDir(), DirName)}
	if s.Mode() != ModeAsk {
		t.Errorf("default %s", s.Mode())
	}
	if err := s.SetMode(ModeAlways); err != nil || s.Mode() != ModeAlways {
		t.Errorf("always: %v %s", err, s.Mode())
	}
	if s.SetMode("sometimes") == nil {
		t.Error("an unknown mode was kept")
	}
	ids := []string{}
	for i := range keptReports + 3 {
		id := strings.Repeat(string("0123456789abcdef"[i%16]), 31) + string("0123456789abcdef"[i/16])
		ids = append(ids, id)
		if err := s.Write(Report{Schema: 1, ID: id, Kind: KindGoPanic, CreatedAt: time.Unix(int64(i), 0).UTC().Format(time.RFC3339), Event: json.RawMessage(`{}`)}); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(filepath.Join(s.Dir, id+".json"), time.Unix(int64(1000+i), 0), time.Unix(int64(1000+i), 0))
	}
	if n := len(s.Pending()); n != keptReports {
		t.Errorf("kept %d", n)
	}
	last := ids[len(ids)-1]
	if err := s.MarkSent(last); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.Dir, sentDir, last+".json")); err != nil {
		t.Errorf("not in sent/: %v", err)
	}
	if err := s.Discard(ids[len(ids)-2]); err != nil || len(s.Pending()) != keptReports-2 {
		t.Errorf("discard: %v %d", err, len(s.Pending()))
	}
	if s.Write(Report{ID: "../../etc/passwd"}) == nil || s.Discard("../x") == nil {
		t.Error("a path was taken for an id")
	}
}

func TestTailKeepsTheLastLines(t *testing.T) {
	tl := &Tail{Lines: 3}
	io.WriteString(tl, "one\ntwo\nthr")
	io.WriteString(tl, "ee\nfour\nfive\nhalf")
	if got := tl.String(); got != "three\nfour\nfive\nhalf" {
		t.Errorf("%q", got)
	}
}
