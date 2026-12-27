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

// WHAT ONE EVENT OF A MACHINE'S STREAM MAY COST THIS APP. An event is held whole before anything reads it, three
// times over while it is put together. So a line that never ends, or an event that never does, ends the
// dial instead. Where an event comes compressed the machine pays far less than it makes this app hold: there
// it is bounded closer, and by what it took on the line (OpeningMax, InflateBudget).

// EventMax is the most one event may be, as it is read: 25 times the largest document seen (1.3 MB).
const EventMax = 32 << 20

var errEventTooLong = errors.New("an event of the machine's stream is too long")

// InflateBudget is the most one compressed event may inflate to for the bytes it took on the line. A picture
// comes to 4/3 of them, a machine's documents to 4 or so, words that repeat to 10 or 20.
func InflateBudget(sent int64) int64 { return 1<<20 + 32*sent }

// readEvents parses an event stream (the WHATWG EventSource format) and
// calls emit for each event, and retry when the server sets a delay. It
// returns when r ends.
func readEvents(r io.Reader, emit func(Event), retry func(ms int)) error {
	return readEventsWith(r, func(e Event) error {
		emit(e)
		return nil
	}, retry, EventMax)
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
		if errors.Is(err, errEventTooLong) {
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

// eventLine is the next line, bounded with the data the event has so far before it is held, also when the event
// is split across many data fields.
func eventLine(br *bufio.Reader, limit, buffered int) (string, error) {
	// Kept as they come and joined once, as bufio's own ReadString does: a picture's line is a megabyte.
	var full [][]byte
	n := 0
	for {
		piece, err := br.ReadSlice('\n')
		if n += len(piece); n > limit-buffered {
			return "", errEventTooLong
		}
		if err == bufio.ErrBufferFull {
			full = append(full, bytes.Clone(piece))
			continue
		}
		if full == nil {
			return string(piece), err
		}
		var line strings.Builder
		line.Grow(n)
		for _, f := range full {
			line.Write(f)
		}
		line.Write(piece)
		return line.String(), err
	}
}
