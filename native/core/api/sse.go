package api

import (
	"bufio"
	"bytes"
	"errors"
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
	return readEventsWith(r, func(e Event) error {
		emit(e)
		return nil
	}, retry, 0)
}

func readEventsWith(r io.Reader, emit func(Event) error, retry func(ms int), limit int) error {
	br := bufio.NewReaderSize(r, 64*1024)
	var (
		name    string
		data    bytes.Buffer
		hasData bool
		id      string
	)
	dispatch := func() error {
		var err error
		if hasData {
			d := data.Bytes()
			if n := len(d); n > 0 && d[n-1] == '\n' {
				d = d[:n-1]
			}
			ev := Event{Name: name, Data: append([]byte(nil), d...), ID: id}
			if ev.Name == "" {
				ev.Name = "message"
			}
			err = emit(ev)
		}
		name, hasData = "", false
		data.Reset()
		return err
	}
	for {
		line, err := eventLine(br, limit, data.Len())
		if errors.Is(err, errOpeningSnapshot) {
			return err
		}
		if len(line) > 0 || err == nil {
			line = strings.TrimRight(line, "\r\n")
			switch {
			case line == "":
				if err := dispatch(); err != nil {
					return err
				}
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

// An opening-capable stream bounds each line and the accumulated data before
// appending, including when a frame is split across several data fields.
func eventLine(br *bufio.Reader, limit, buffered int) (string, error) {
	if limit == 0 {
		return br.ReadString('\n')
	}
	var line strings.Builder
	for {
		piece, err := br.ReadSlice('\n')
		if len(piece) > limit-buffered-line.Len() {
			return "", errOpeningSnapshot
		}
		if line.Len() == 0 && err != bufio.ErrBufferFull {
			return string(piece), err
		}
		line.Write(piece)
		if err != bufio.ErrBufferFull {
			return line.String(), err
		}
	}
}
