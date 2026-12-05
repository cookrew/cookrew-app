//go:build !js

package crash

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// DSN is where reports go: a Sentry DSN (https://<public key>@<host>/<project>),
// our own Sentry-compatible server. Its key is public by design: it lets a
// client post events, nothing else.
type DSN struct {
	Raw       string
	Endpoint  string // https://<host>/api/<project>/envelope/
	PublicKey string
}

// ParseDSN reads a DSN; empty is "keep reports on this machine".
func ParseDSN(raw string) (DSN, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return DSN{}, errors.New("crash: no report server is set")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User == nil || u.User.Username() == "" || u.Host == "" {
		return DSN{}, errors.New("crash: invalid report server DSN")
	}
	if _, hasPassword := u.User.Password(); hasPassword || u.RawQuery != "" || u.Fragment != "" {
		return DSN{}, errors.New("crash: expected a public report server DSN")
	}
	path := strings.Trim(u.Path, "/")
	i := strings.LastIndex(path, "/")
	project, prefix := path, ""
	if i >= 0 {
		prefix, project = "/"+path[:i], path[i+1:]
	}
	if project == "" {
		return DSN{}, errors.New("crash: report server DSN has no project")
	}
	return DSN{Raw: raw, PublicKey: u.User.Username(), Endpoint: fmt.Sprintf("%s://%s%s/api/%s/envelope/", u.Scheme, u.Host, prefix, project)}, nil
}

// userReport is Sentry's user feedback item, joined to the event by its id. No
// name or email: the person is not asked who they are.
type userReport struct {
	EventID  string `json:"event_id"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Comments string `json:"comments"`
}

// Outgoing is everything a send carries, in the order the envelope has it.
// What the sheet's VIEW REPORT shows is this, so the person reads what goes.
type Outgoing struct {
	Event       json.RawMessage `json:"event"`
	Attachments []Attachment    `json:"attachments"`
	Feedback    string          `json:"feedback,omitempty"`
}

// Prepare is the report with the person's words, redacted like the rest.
func Prepare(r Report, words, home string) Outgoing {
	return Outgoing{Event: r.Event, Attachments: r.Attachments, Feedback: Redact(strings.TrimSpace(words), home)}
}

// Preview is Outgoing as indented JSON.
func (o Outgoing) Preview() string {
	var event any
	json.Unmarshal(o.Event, &event)
	data, _ := json.MarshalIndent(struct {
		Event       any          `json:"event"`
		Attachments []Attachment `json:"attachments"`
		Feedback    string       `json:"feedback,omitempty"`
	}{event, o.Attachments, o.Feedback}, "", "  ")
	return string(data)
}

// withAttachments is the event with each attachment's text in its extra, under
// "attachment: <filename>". GlitchTip drops envelope attachment items (7.0's
// ingest lists them as ignored), so without this the daemon's log tail and a Go
// stack would never reach it. The text is the attachment's, already redacted:
// what VIEW REPORT shows is still what goes. An event that is not a JSON object
// goes as it was.
func withAttachments(event json.RawMessage, attachments []Attachment) json.RawMessage {
	if len(attachments) == 0 {
		return event
	}
	var e map[string]json.RawMessage
	if err := json.Unmarshal(event, &e); err != nil || e == nil {
		return event
	}
	var extra map[string]json.RawMessage
	if raw, ok := e["extra"]; ok {
		json.Unmarshal(raw, &extra)
	}
	if extra == nil {
		extra = map[string]json.RawMessage{}
	}
	for _, a := range attachments {
		text, err := json.Marshal(a.Text)
		if err != nil {
			return event
		}
		extra["attachment: "+a.Filename] = text
	}
	merged, err := json.Marshal(extra)
	if err != nil {
		return event
	}
	e["extra"] = merged
	out, err := json.Marshal(e)
	if err != nil {
		return event
	}
	return out
}

// Envelope is the Sentry envelope for id: the event (its attachments' text in
// its extra, for GlitchTip), each attachment (for a Sentry), and the feedback as
// a user_report (https://develop.sentry.dev/sdk/envelopes/).
func (o Outgoing) Envelope(id string, dsn DSN, now time.Time) []byte {
	var b bytes.Buffer
	head, _ := json.Marshal(map[string]string{"event_id": id, "sent_at": now.UTC().Format(time.RFC3339), "dsn": dsn.Raw})
	b.Write(head)
	b.WriteByte('\n')
	item := func(header map[string]any, body []byte) {
		header["length"] = len(body)
		h, _ := json.Marshal(header)
		b.Write(h)
		b.WriteByte('\n')
		b.Write(body)
		b.WriteByte('\n')
	}
	item(map[string]any{"type": "event", "content_type": "application/json"}, withAttachments(o.Event, o.Attachments))
	for _, a := range o.Attachments {
		item(map[string]any{"type": "attachment", "filename": a.Filename, "content_type": "text/plain", "attachment_type": "event.attachment"}, []byte(a.Text))
	}
	if o.Feedback != "" {
		body, _ := json.Marshal(userReport{EventID: id, Name: "Cookrew user", Comments: o.Feedback})
		item(map[string]any{"type": "user_report"}, body)
	}
	return b.Bytes()
}

// Send posts one envelope; nil means the server took it.
func Send(ctx context.Context, client *http.Client, dsn DSN, id string, o Outgoing, version string) error {
	if client == nil {
		client = &http.Client{
			Timeout: 20 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, dsn.Endpoint, bytes.NewReader(o.Envelope(id, dsn, time.Now())))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-sentry-envelope")
	req.Header.Set("X-Sentry-Auth", fmt.Sprintf("Sentry sentry_version=7, sentry_client=cookrew-mygo/%s, sentry_key=%s", version, dsn.PublicKey))
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, io.LimitReader(resp.Body, 64*1024))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("crash: the report server answered %d", resp.StatusCode)
	}
	return nil
}
