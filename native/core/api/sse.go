package api

import (
	"bufio"
	"bytes"
	"io"
	"strconv"
	"strings"
)

// Event is one server-sent event.
type Event struct {
	Name string // "message" when the stream names none
	Data []byte
	ID   string
}

// readEvents parses an event stream (the WHATWG EventSource format) and
// calls emit for each event, and retry when the server sets a delay. It
// returns when r ends.
func readEvents(r io.Reader, emit func(Event), retry func(ms int)) error {
	br := bufio.NewReaderSize(r, 64*1024)
	var (
		name    string
		data    bytes.Buffer
		hasData bool
		id      string
	)
	dispatch := func() {
		if hasData {
			d := data.Bytes()
			if n := len(d); n > 0 && d[n-1] == '\n' {
				d = d[:n-1]
			}
			ev := Event{Name: name, Data: append([]byte(nil), d...), ID: id}
			if ev.Name == "" {
				ev.Name = "message"
			}
			emit(ev)
		}
		name, hasData = "", false
		data.Reset()
	}
	for {
		line, err := br.ReadString('\n')
		if len(line) > 0 || err == nil {
			line = strings.TrimRight(line, "\r\n")
			switch {
			case line == "":
				dispatch()
			case strings.HasPrefix(line, ":"):
				// comment / keep-alive
			default:
				field, value, _ := strings.Cut(line, ":")
				value = strings.TrimPrefix(value, " ")
				switch field {
				case "event":
					name = value
				case "data":
					data.WriteString(value)
					data.WriteByte('\n')
					hasData = true
				case "id":
					if !strings.ContainsRune(value, 0) {
						id = value
					}
				case "retry":
					if ms, e := strconv.Atoi(value); e == nil && retry != nil {
						retry(ms)
					}
				}
			}
		}
		if err != nil {
			if err == io.EOF {
				return nil
			}
			return err
		}
	}
}
