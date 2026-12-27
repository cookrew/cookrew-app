package api

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
)

// OpeningMax is the most a packed opening may inflate to, twenty times the largest seen (0.6 MB); a longer one is asked for
// again plain, where the machine pays for every byte (EventMax).
const OpeningMax = 12 << 20

// OpeningSnapshot identifies the frames a stream can bring in padded gzip members.
// The zero value leaves all events as they arrive.
type OpeningSnapshot int

const (
	OpeningWorkspace OpeningSnapshot = iota + 1
	OpeningFleet
)

const openingSnapshotQuery = "opening=gzip"

var errOpeningSnapshot = errors.New("invalid compressed opening snapshot")

// openingEvents restores the original event before its consumer sees it. Each
// dial gets its own opening state. A packed frame past its slot ends the dial.
func openingEvents(kind OpeningSnapshot, emit func(Event)) func(Event) error {
	workspace, fleet, rest := kind == OpeningWorkspace, kind == OpeningFleet, false
	return func(e Event) error {
		var fleetType string
		switch e.Name {
		case "workspace-gzip":
			if !workspace {
				return errOpeningSnapshot
			}
			e.Name = "workspace"
		case "snapshot-gzip":
			if !fleet {
				return errOpeningSnapshot
			}
			fleetType, e.Name = "snapshot", "message"
		case "rest-gzip":
			if !rest {
				return errOpeningSnapshot
			}
			fleetType, e.Name = "rest", "message"
		default:
			if fleet && e.Name == "message" {
				rest = isFleetFirst(e.Data)
			} else {
				rest = false
			}
			workspace, fleet = false, false
			emit(e)
			return nil
		}
		data, err := unpackOpening(e.Data)
		if err != nil {
			return err
		}
		if fleetType != "" {
			var part fleetOpeningPart
			if json.Unmarshal(data, &part) != nil || part.Type != fleetType {
				return errOpeningSnapshot
			}
			rest = part.Type == "snapshot" && part.More
		}
		workspace, fleet = false, false
		e.Data = data
		emit(e)
		return nil
	}
}

type fleetOpeningPart struct {
	Type string
	More bool
}

func isFleetFirst(data []byte) bool {
	var frame fleetOpeningPart
	return json.Unmarshal(data, &frame) == nil && frame.Type == "snapshot" && frame.More
}

// The wire value is a JSON string of base64 without escapes. Read one member,
// its checksum, and no trailing bytes. The pad is part of the gzip header.
func unpackOpening(data []byte) ([]byte, error) {
	if len(data) < 2 || data[0] != '"' || data[len(data)-1] != '"' {
		return nil, errOpeningSnapshot
	}
	source := bufio.NewReader(base64.NewDecoder(base64.StdEncoding.Strict(), bytes.NewReader(data[1:len(data)-1])))
	reader, err := gzip.NewReader(source)
	if err != nil {
		return nil, errOpeningSnapshot
	}
	defer reader.Close()
	reader.Multistream(false)
	most := min(OpeningMax, InflateBudget(int64(base64.StdEncoding.DecodedLen(len(data)-2))))
	plain, err := io.ReadAll(io.LimitReader(reader, most+1))
	if err != nil || int64(len(plain)) > most || !json.Valid(plain) {
		return nil, errOpeningSnapshot
	}
	if _, err := source.ReadByte(); err != io.EOF {
		return nil, errOpeningSnapshot
	}
	return plain, nil
}
