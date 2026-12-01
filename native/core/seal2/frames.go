package seal2

import (
	"encoding/binary"
	"errors"
	"regexp"
	"unicode/utf8"
)

// Field is one name and value of a frame's fields, in the order they are sent
// (frames.ts · Fields: a record whose order is its insertion order).
type Field struct{ Name, Value string }

// Fields is an ordered list of fields with no repeats.
type Fields []Field

// Get is the value of a field, and whether it is there.
func (f Fields) Get(name string) (string, bool) {
	for _, x := range f {
		if x.Name == name {
			return x.Value, true
		}
	}
	return "", false
}

// Kind is a frame's type (spec.ts §4).
type Kind uint8

const (
	KindOpen Kind = iota + 1
	KindHead
	KindData
	KindEnd
	KindAbort
	KindAck
	KindPing
	KindCredit
	KindGoaway
)

var kindNames = [...]string{"", "open", "head", "data", "end", "abort", "ack", "ping", "credit", "goaway"}

func (k Kind) String() string {
	if int(k) < len(kindNames) {
		return kindNames[k]
	}
	return "?"
}

func (k Kind) sessionWide() bool { return k == KindAck || k == KindPing || k == KindGoaway }

// Frame is one frame, one per record. Only the members of its kind are read.
type Frame struct {
	Kind   Kind
	Stream uint32
	Type   string // open
	Fields Fields // open, head
	Status int    // head
	Data   []byte // data
	Code   int    // abort, goaway
	Reason string // abort, goaway
	Next   uint64 // ack
	Bytes  uint32 // credit
}

var (
	streamKind = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	fieldName  = regexp.MustCompile("^:?[!#$%&'*+.^_`|~0-9a-z-]+$")
	reserved   = map[string]bool{"__proto__": true, "constructor": true, "prototype": true}
	reservedK  = map[string]bool{"__proto__": true, "constructor": true, "prototype": true, "hasownproperty": true, "tostring": true, "valueof": true}
)

// IsStreamKind is frames.ts · isStreamKind.
func IsStreamKind(kind string) bool { return streamKind.MatchString(kind) && !reservedK[kind] }

// EncodeFields is frames.ts · encodeFields.
func EncodeFields(fields Fields) ([]byte, error) {
	if len(fields) > FieldsMaxCount {
		return nil, errors.New("too many fields")
	}
	out := u16(len(fields))
	seen := map[string]bool{}
	for _, f := range fields {
		if !fieldName.MatchString(f.Name) || reserved[f.Name] || seen[f.Name] {
			return nil, errors.New("not a field name: " + f.Name)
		}
		seen[f.Name] = true
		out = append(out, u16(len(f.Name))...)
		out = append(out, f.Name...)
		out = append(out, u32(uint32(len(f.Value)))...)
		out = append(out, f.Value...)
	}
	if len(out) > FieldsMaxBytes {
		return nil, errors.New("these fields are too large")
	}
	return out, nil
}

func decodeFields(b []byte) (Fields, bool) {
	if len(b) > FieldsMaxBytes || len(b) < 2 {
		return nil, false
	}
	count := int(binary.BigEndian.Uint16(b))
	if count > FieldsMaxCount {
		return nil, false
	}
	out := Fields{}
	seen := map[string]bool{}
	at := 2
	for range count {
		if at+2 > len(b) {
			return nil, false
		}
		nl := int(binary.BigEndian.Uint16(b[at:]))
		at += 2
		if at+nl+4 > len(b) {
			return nil, false
		}
		name := b[at : at+nl]
		at += nl
		vl := int(binary.BigEndian.Uint32(b[at:]))
		at += 4
		if vl < 0 || at+vl > len(b) {
			return nil, false
		}
		value := b[at : at+vl]
		at += vl
		if !utf8.Valid(name) || !utf8.Valid(value) || !fieldName.Match(name) || reserved[string(name)] || seen[string(name)] {
			return nil, false
		}
		seen[string(name)] = true
		out = append(out, Field{string(name), string(value)})
	}
	return out, at == len(b)
}

func coded(code int, reason string) ([]byte, error) {
	if len(reason) > ReasonMaxBytes {
		return nil, errors.New("this reason is too long")
	}
	return append(u16(code), reason...), nil
}

// EncodeFrame is frames.ts · encodeFrame2.
func EncodeFrame(f Frame) ([]byte, error) {
	if f.Kind < KindOpen || f.Kind > KindGoaway {
		return nil, errors.New("not a frame kind")
	}
	if f.Kind.sessionWide() != (f.Stream == 0) {
		return nil, errors.New("a " + f.Kind.String() + " frame cannot name that stream")
	}
	var body []byte
	var err error
	switch f.Kind {
	case KindOpen:
		if !IsStreamKind(f.Type) {
			return nil, errors.New("not a stream kind: " + f.Type)
		}
		var fields []byte
		if fields, err = EncodeFields(f.Fields); err == nil {
			body = concat([]byte{byte(len(f.Type))}, []byte(f.Type), fields)
		}
	case KindHead:
		var fields []byte
		if fields, err = EncodeFields(f.Fields); err == nil {
			body = concat(u16(f.Status), fields)
		}
	case KindData:
		if len(f.Data) == 0 || len(f.Data) > DataMax {
			return nil, errors.New("a data frame carries 1 to DATA_MAX bytes")
		}
		body = f.Data
	case KindAbort, KindGoaway:
		body, err = coded(f.Code, f.Reason)
	case KindAck:
		body = u64(f.Next)
	case KindCredit:
		body = u32(f.Bytes)
	}
	if err != nil {
		return nil, err
	}
	return concat([]byte{byte(f.Kind)}, u32(f.Stream), body), nil
}

func readCoded(b []byte) (int, string, bool) {
	if len(b) < 2 || len(b) > 2+ReasonMaxBytes || !utf8.Valid(b[2:]) {
		return 0, "", false
	}
	return int(binary.BigEndian.Uint16(b)), string(b[2:]), true
}

// DecodeFrame is frames.ts · decodeFrame2: a frame, or false for what is not one.
func DecodeFrame(raw []byte) (Frame, bool) {
	if len(raw) < FrameHead {
		return Frame{}, false
	}
	k := Kind(raw[0])
	if k < KindOpen || k > KindGoaway {
		return Frame{}, false
	}
	stream := binary.BigEndian.Uint32(raw[1:])
	body := raw[FrameHead:]
	f := Frame{Kind: k, Stream: stream}
	if k.sessionWide() {
		if stream != 0 {
			return Frame{}, false
		}
		switch k {
		case KindAck:
			if len(body) != 8 {
				return Frame{}, false
			}
			high := binary.BigEndian.Uint32(body)
			if high >= 0x200000 {
				return Frame{}, false
			}
			f.Next = binary.BigEndian.Uint64(body)
		case KindPing:
			if len(body) != 0 {
				return Frame{}, false
			}
		case KindGoaway:
			code, reason, ok := readCoded(body)
			if !ok {
				return Frame{}, false
			}
			f.Code, f.Reason = code, reason
		}
		return f, true
	}
	if stream == 0 {
		return Frame{}, false
	}
	switch k {
	case KindOpen:
		n := 0
		if len(body) > 0 {
			n = int(body[0])
		}
		if len(body) < 1+n {
			return Frame{}, false
		}
		typ := string(body[1 : 1+n])
		if !IsStreamKind(typ) {
			return Frame{}, false
		}
		fields, ok := decodeFields(body[1+n:])
		if !ok {
			return Frame{}, false
		}
		f.Type, f.Fields = typ, fields
	case KindHead:
		if len(body) < 2 {
			return Frame{}, false
		}
		f.Status = int(binary.BigEndian.Uint16(body))
		fields, ok := decodeFields(body[2:])
		if !ok || f.Status < 100 || f.Status > 599 {
			return Frame{}, false
		}
		f.Fields = fields
	case KindData:
		if len(body) == 0 || len(body) > DataMax {
			return Frame{}, false
		}
		f.Data = append([]byte(nil), body...)
	case KindEnd:
		if len(body) != 0 {
			return Frame{}, false
		}
	case KindAbort:
		code, reason, ok := readCoded(body)
		if !ok {
			return Frame{}, false
		}
		f.Code, f.Reason = code, reason
	case KindCredit:
		if len(body) != 4 {
			return Frame{}, false
		}
		f.Bytes = binary.BigEndian.Uint32(body)
		if f.Bytes == 0 {
			return Frame{}, false
		}
	}
	return f, true
}
