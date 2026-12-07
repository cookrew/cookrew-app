//go:build !js

package daemon

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A stand-in for cookrewd with entry.ts's contract: the owner link on fd 3 (on
// Windows, the named pipe in COOKREWD_OWNER_PIPE), exit when stdin ends,
// COOKREWD_USER_DATA in the environment.
const fakeEntry = `
const net = require('node:net')
const sock = process.env.COOKREWD_OWNER_PIPE
  ? net.connect(process.env.COOKREWD_OWNER_PIPE)
  : new net.Socket({ fd: Number(process.env.COOKREWD_OWNER_FD) })
process.stdin.on('end', () => process.exit(0)); process.stdin.resume()
let buf = ''
sock.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const f = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
    if (f.t === 'invoke') {
      sock.write(JSON.stringify({ t: 'result', id: f.id, ok: true, value: { channel: f.channel, userData: process.env.COOKREWD_USER_DATA } }) + '\n')
      sock.write(JSON.stringify({ t: 'event', channel: 'hello', args: [f.channel] }) + '\n')
    }
  }
})
`

func TestLaunchInvokeStop(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not found")
	}
	dir := t.TempDir()
	entry := filepath.Join(dir, "index.cjs")
	os.WriteFile(entry, []byte(fakeEntry), 0o644)
	events := make(chan string, 1)
	d, err := Launch(Options{
		Runtime:  node,
		Entry:    entry,
		UserData: filepath.Join(dir, "daemon"),
		OnEvent:  func(ch string, args []any) { events <- ch + ":" + args[0].(string) },
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	v, err := d.Link.Invoke(ctx, "state:get")
	if err != nil {
		t.Fatal(err)
	}
	m := v.(map[string]any)
	if m["channel"] != "state:get" || !strings.HasSuffix(m["userData"].(string), "daemon") {
		t.Fatalf("answer %#v", m)
	}
	if e := <-events; e != "hello:state:get" {
		t.Fatal(e)
	}
	d.Stop()
	select {
	case <-d.Exited():
		if d.Err() != nil {
			t.Fatalf("exit %v", d.Err())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("daemon did not exit when the leash dropped")
	}
}
