package seal2

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"sync"
)

// Direction says which way a record goes (records.ts · Direction).
type Direction uint8

const (
	ToResponder Direction = 1
	ToInitiator Direction = 2
)

// Record is one sealed record: its sequence number and its box (ciphertext | tag).
type Record struct {
	Seq uint64
	Box []byte
}

// NextEpochSecret is s_(n+1) = HKDF(s_n, "", "cookrew-seal/2 next", 32).
func NextEpochSecret(secret []byte) []byte { return HKDF(secret, nil, Label+" next", 32) }

// EpochKeyBytes is an epoch's AES key and IV (records.ts · epochKeyBytes).
func EpochKeyBytes(secret []byte) (key, iv []byte) {
	return HKDF(secret, nil, Label+" key", 32), HKDF(secret, nil, Label+" iv", 12)
}

func nonceOf(iv []byte, seq uint64) []byte {
	out := make([]byte, 12)
	var counter [12]byte
	binary.BigEndian.PutUint64(counter[4:], seq)
	for i := range out {
		out[i] = iv[i] ^ counter[i]
	}
	return out
}

func aadOf(d Direction, seq uint64) []byte { return concat([]byte(Label), []byte{byte(d)}, u64(seq)) }

type epochKey struct {
	aead cipher.AEAD
	iv   []byte
}

// keyChain walks one direction's secrets forward and forgets the ones behind.
type keyChain struct {
	floor       uint64
	floorSecret []byte
	keys        map[uint64]*epochKey
}

func newKeyChain(first []byte) *keyChain {
	return &keyChain{floorSecret: append([]byte(nil), first...), keys: map[uint64]*epochKey{}}
}

func (c *keyChain) at(epoch uint64) *epochKey {
	if epoch < c.floor {
		return nil
	}
	if k, ok := c.keys[epoch]; ok {
		return k
	}
	secret := c.floorSecret
	for step := c.floor; step < epoch; step++ {
		secret = NextEpochSecret(secret)
	}
	key, iv := EpochKeyBytes(secret)
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	k := &epochKey{aead, iv}
	c.keys[epoch] = k
	return k
}

func (c *keyChain) advance(epoch uint64) {
	for c.floor < epoch {
		delete(c.keys, c.floor)
		c.floorSecret = NextEpochSecret(c.floorSecret)
		c.floor++
	}
}

// Session seals and opens one session's records (records.ts · createSeal2Session).
type Session struct {
	ID    string
	sends Direction
	opens Direction

	mu            sync.Mutex
	send, open    *keyChain
	next          uint64
	highestOpened int64
}

// NewSession is the session of one end: what it sends is sealed with sendSecret.
func NewSession(id string, sendSecret, openSecret []byte, sends Direction) *Session {
	opens := ToInitiator
	if sends == ToInitiator {
		opens = ToResponder
	}
	return &Session{ID: id, sends: sends, opens: opens, send: newKeyChain(sendSecret), open: newKeyChain(openSecret), highestOpened: -1}
}

// Seal makes the next record.
func (s *Session) Seal(plain []byte) (Record, error) {
	if len(plain) > RecordMax {
		return Record{}, errors.New("this record is too large")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.next >= SeqLimit {
		return Record{}, errors.New("this session is used up")
	}
	seq := s.next
	s.next++
	epoch := seq / EpochRecords
	s.send.advance(epoch)
	k := s.send.at(epoch)
	if k == nil {
		return Record{}, errors.New("this epoch is gone")
	}
	return Record{seq, k.aead.Seal(nil, nonceOf(k.iv, seq), plain, aadOf(s.sends, seq))}, nil
}

// Open reads a record, or nil for one that does not open.
func (s *Session) Open(r Record) []byte {
	if r.Seq >= SeqLimit {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	epoch := r.Seq / EpochRecords
	k := s.open.at(epoch)
	if k == nil {
		return nil
	}
	plain, err := k.aead.Open(nil, nonceOf(k.iv, r.Seq), r.Box, aadOf(s.opens, r.Seq))
	if err != nil {
		return nil
	}
	if int64(r.Seq) > s.highestOpened {
		s.highestOpened = int64(r.Seq)
		floor := uint64(0)
		if r.Seq > Window {
			floor = r.Seq - Window
		}
		s.open.advance(floor / EpochRecords)
	}
	if plain == nil {
		plain = []byte{}
	}
	return plain
}

// EncodeRecord is the wire form: u32 (8 + |box|) | u64 seq | box (canvas-seal-wire.ts · encodeRecord).
func EncodeRecord(r Record) []byte {
	return concat(u32(uint32(8+len(r.Box))), u64(r.Seq), r.Box)
}

// RecordReader cuts a byte stream into records (canvas-seal-wire.ts · createRecordReader).
type RecordReader struct {
	buf  []byte
	dead bool
}

var errRecordSize = errors.New("this record is too large, or too small to be one")

// Push takes a chunk and gives every record it completes.
func (r *RecordReader) Push(chunk []byte) ([]Record, error) {
	if r.dead {
		return nil, errors.New("this stream already failed")
	}
	r.buf = append(r.buf, chunk...)
	var out []Record
	const largest = 8 + RecordMax + 16
	for len(r.buf) >= 4 {
		n := int(binary.BigEndian.Uint32(r.buf))
		if n > largest || n < 8+16 {
			r.dead, r.buf = true, nil
			return out, errRecordSize
		}
		if len(r.buf) < 4+n {
			break
		}
		seq := binary.BigEndian.Uint64(r.buf[4:])
		out = append(out, Record{seq, append([]byte(nil), r.buf[12:4+n]...)})
		r.buf = r.buf[4+n:]
	}
	if len(r.buf) == 0 {
		r.buf = nil
	}
	return out, nil
}

// InboxAnswer is what became of a record (canvas-seal-wire.ts · InboxAnswer).
type InboxAnswer string

const (
	Taken     InboxAnswer = "taken"
	Duplicate InboxAnswer = "duplicate"
	Ahead     InboxAnswer = "ahead"
	Forged    InboxAnswer = "forged"
)

// inbox delivers records in sequence, each once.
type inbox struct {
	session   *Session
	deliver   func([]byte)
	held      map[uint64][]byte
	heldBytes int
	next      uint64
}

func (in *inbox) accept(r Record) InboxAnswer {
	if _, ok := in.held[r.Seq]; r.Seq < in.next || ok {
		return Duplicate
	}
	if r.Seq >= in.next+Window {
		return Ahead
	}
	if r.Seq != in.next && in.heldBytes+len(r.Box) > InboxBytes {
		return Ahead
	}
	plain := in.session.Open(r)
	if plain == nil {
		return Forged
	}
	in.held[r.Seq] = plain
	in.heldBytes += len(plain)
	for {
		ready, ok := in.held[in.next]
		if !ok {
			break
		}
		delete(in.held, in.next)
		in.heldBytes -= len(ready)
		in.next++
		in.deliver(ready)
	}
	return Taken
}
