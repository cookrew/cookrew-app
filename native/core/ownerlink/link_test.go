package ownerlink

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"reflect"
	"testing"
	"time"
)

func TestCodecRoundTrip(t *testing.T) {
	in := map[string]any{
		"a":    []byte{0, 1, 2, 255},
		"b":    []any{"x", 1.5, true, nil},
		"note": map[string]any{"$ref": "content, not bytes", "n": 2.0},
	}
	raw, err := json.Marshal(Encode(in))
	if err != nil {
		t.Fatal(err)
	}
	var generic any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatal(err)
	}
	if got := Decode(generic); !reflect.DeepEqual(got, in) {
		t.Fatalf("round trip\n got %#v\nwant %#v", got, in)
	}
	if !bytes.Contains(raw, []byte(`"$obj"`)) || !bytes.Contains(raw, []byte(`"$bytes":"AAEC/w=="`)) {
		t.Fatalf("wire form %s", raw)
	}
}

// fakeDaemon answers invokes on the other end of a pipe as owner-link.ts does.
func fakeDaemon(t *testing.T, conn net.Conn, handle func(channel string, args []any) (any, error)) {
	t.Helper()
	go func() {
		sc := bufio.NewScanner(conn)
		for sc.Scan() {
			v, err := decodeLine(sc.Bytes())
			if err != nil {
				continue
			}
			f := v.(map[string]any)
			if f["t"] != "invoke" {
				continue
			}
			value, herr := handle(f["channel"].(string), f["args"].([]any))
			reply := map[string]any{"t": "result", "id": f["id"], "ok": herr == nil}
			if herr != nil {
				reply["error"] = herr.Error()
			} else {
				reply["value"] = value
			}
			line, _ := encodeLine(reply)
			conn.Write(line)
		}
	}()
}

func TestInvokeResultAndError(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	fakeDaemon(t, b, func(channel string, args []any) (any, error) {
		if channel == "boom" {
			return nil, errors.New("handler failed")
		}
		return map[string]any{"echo": args[0]}, nil
	})
	l := New(a, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	v, err := l.Invoke(ctx, "state:get", []byte("hi"))
	if err != nil {
		t.Fatal(err)
	}
	if got := v.(map[string]any)["echo"]; !reflect.DeepEqual(got, []byte("hi")) {
		t.Fatalf("echo %#v", got)
	}
	_, err = l.Invoke(ctx, "boom")
	var re *RemoteError
	if !errors.As(err, &re) || re.Message != "handler failed" {
		t.Fatalf("err %v", err)
	}
}

func TestEventsAndClose(t *testing.T) {
	a, b := net.Pipe()
	got := make(chan string, 1)
	l := New(a, func(channel string, args []any) { got <- channel + ":" + args[0].(string) })
	line, _ := encodeLine(map[string]any{"t": "event", "channel": "state-changed", "args": []any{"w1"}})
	go b.Write(line)
	select {
	case s := <-got:
		if s != "state-changed:w1" {
			t.Fatal(s)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no event")
	}

	// A call in flight fails when the daemon goes away.
	errc := make(chan error, 1)
	go func() {
		_, err := l.Invoke(context.Background(), "never")
		errc <- err
	}()
	// Drain the invoke so the pipe write completes, then hang up.
	br := bufio.NewReader(b)
	br.ReadBytes('\n')
	b.Close()
	select {
	case err := <-errc:
		if !errors.Is(err, ErrClosed) {
			t.Fatalf("err %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("invoke did not fail")
	}
	<-l.Done()
}
