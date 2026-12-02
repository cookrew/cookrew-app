package app

import (
	"math"
	"strconv"
	"strings"
)

// A QR code, as shared/qr.ts draws it: byte mode, versions 1–10, the mask
// with the lowest penalty. Equal module for module to the TS (qr_test.go),
// so a phone scans the same picture from either app.

type qrLevel byte

const qrMaxVersion = 10

var qrTotal = [...]int{0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346}

type qrEC struct{ ec, g1, g2 int }

var qrECs = map[qrLevel][11]qrEC{
	'L': {{}, {7, 1, 0}, {10, 1, 0}, {15, 1, 0}, {20, 1, 0}, {26, 1, 0}, {18, 2, 0}, {20, 2, 0}, {24, 2, 0}, {30, 2, 0}, {18, 2, 2}},
	'M': {{}, {10, 1, 0}, {16, 1, 0}, {26, 1, 0}, {18, 2, 0}, {24, 2, 0}, {16, 4, 0}, {18, 4, 0}, {22, 2, 2}, {22, 3, 2}, {26, 4, 1}},
	'Q': {{}, {13, 1, 0}, {22, 1, 0}, {18, 2, 0}, {26, 2, 0}, {18, 2, 2}, {24, 4, 0}, {18, 2, 4}, {22, 4, 2}, {20, 4, 4}, {24, 6, 2}},
	'H': {{}, {17, 1, 0}, {28, 1, 0}, {22, 2, 0}, {16, 4, 0}, {22, 2, 2}, {28, 4, 0}, {26, 4, 1}, {26, 4, 2}, {24, 4, 4}, {28, 6, 2}},
}

var qrLevelBits = map[qrLevel]int{'L': 1, 'M': 0, 'Q': 3, 'H': 2}

var qrAlign = [...][]int{{}, {}, {6, 18}, {6, 22}, {6, 26}, {6, 30}, {6, 34}, {6, 22, 38}, {6, 24, 42}, {6, 26, 46}, {6, 28, 50}}

func qrSize(v int) int { return v*4 + 17 }

func qrDataCodewords(v int, l qrLevel) int {
	e := qrECs[l][v]
	return qrTotal[v] - e.ec*(e.g1+e.g2)
}

func qrCapacity(v int, l qrLevel) int {
	count := 8
	if v >= 10 {
		count = 16
	}
	return (qrDataCodewords(v, l)*8 - 4 - count) / 8
}

var qrExp, qrLog = func() ([512]int, [256]int) {
	var exp [512]int
	var log [256]int
	x := 1
	for i := 0; i < 255; i++ {
		exp[i], log[x] = x, i
		x <<= 1
		if x&0x100 != 0 {
			x ^= 0x11d
		}
	}
	for i := 255; i < 512; i++ {
		exp[i] = exp[i-255]
	}
	return exp, log
}()

func gfMul(a, b int) int {
	if a == 0 || b == 0 {
		return 0
	}
	return qrExp[qrLog[a]+qrLog[b]]
}

func reedSolomon(data []byte, degree int) []byte {
	gen := []int{1}
	for i := 0; i < degree; i++ {
		next := make([]int, len(gen)+1)
		for j := range gen {
			next[j] ^= gen[j]
			next[j+1] ^= gfMul(gen[j], qrExp[i])
		}
		gen = next
	}
	rem := make([]int, degree)
	for _, b := range data {
		f := int(b) ^ rem[0]
		copy(rem, rem[1:])
		rem[degree-1] = 0
		for j := 0; j < degree; j++ {
			rem[j] ^= gfMul(gen[j+1], f)
		}
	}
	out := make([]byte, degree)
	for i, r := range rem {
		out[i] = byte(r)
	}
	return out
}

func qrData(text string, v int, l qrLevel) []byte {
	var bits []byte
	push := func(value, n int) {
		for i := n - 1; i >= 0; i-- {
			bits = append(bits, byte(value>>i&1))
		}
	}
	total := qrDataCodewords(v, l)
	push(4, 4)
	count := 8
	if v >= 10 {
		count = 16
	}
	push(len(text), count)
	for i := 0; i < len(text); i++ {
		push(int(text[i]), 8)
	}
	push(0, min(4, total*8-len(bits)))
	if len(bits)%8 != 0 {
		push(0, 8-len(bits)%8)
	}
	out := make([]byte, total)
	for i, b := range bits {
		if b != 0 {
			out[i>>3] |= 0x80 >> (i & 7)
		}
	}
	for i, pad := len(bits)/8, 0; i < total; i, pad = i+1, pad+1 {
		out[i] = 0x11
		if pad%2 == 0 {
			out[i] = 0xec
		}
	}
	return out
}

func qrFinal(data []byte, v int, l qrLevel) []byte {
	e := qrECs[l][v]
	n := e.g1 + e.g2
	short := len(data) / n
	var blocks, ecs [][]byte
	off, longest := 0, 0
	for i := 0; i < n; i++ {
		length := short
		if i >= e.g1 {
			length++
		}
		b := data[off : off+length]
		off += length
		blocks = append(blocks, b)
		ecs = append(ecs, reedSolomon(b, e.ec))
		longest = max(longest, length)
	}
	var out []byte
	for i := 0; i < longest; i++ {
		for _, b := range blocks {
			if i < len(b) {
				out = append(out, b[i])
			}
		}
	}
	for i := 0; i < e.ec; i++ {
		for _, b := range ecs {
			out = append(out, b[i])
		}
	}
	return out
}

type qrGrid struct{ mod, res [][]bool }

func (g *qrGrid) set(r, c int, dark bool) { g.mod[r][c], g.res[r][c] = dark, true }

func bch(value, poly, bits, dataBits int) int {
	rest := value << (bits - dataBits)
	for i := dataBits - 1; i >= 0; i-- {
		if rest&(1<<(bits-dataBits+i)) != 0 {
			rest ^= poly << i
		}
	}
	return value<<(bits-dataBits) | rest
}

func qrFunctions(g *qrGrid, v int) {
	n := qrSize(v)
	finder := func(row, col int) {
		for r := -1; r <= 7; r++ {
			for c := -1; c <= 7; c++ {
				rr, cc := row+r, col+c
				if rr < 0 || cc < 0 || rr >= n || cc >= n {
					continue
				}
				inner := r >= 0 && r <= 6 && c >= 0 && c <= 6
				ring := r == 0 || r == 6 || c == 0 || c == 6
				core := r >= 2 && r <= 4 && c >= 2 && c <= 4
				g.set(rr, cc, inner && (ring || core))
			}
		}
	}
	finder(0, 0)
	finder(0, n-7)
	finder(n-7, 0)
	for i := 8; i < n-8; i++ {
		g.set(6, i, i%2 == 0)
		g.set(i, 6, i%2 == 0)
	}
	last := n - 1
	for _, row := range qrAlign[v] {
		for _, col := range qrAlign[v] {
			if row == 6 && col == 6 || row == 6 && col == last-6 || row == last-6 && col == 6 {
				continue
			}
			for r := -2; r <= 2; r++ {
				for c := -2; c <= 2; c++ {
					g.set(row+r, col+c, max(abs(r), abs(c)) != 1)
				}
			}
		}
	}
	g.set(n-8, 8, true)
	for i := 0; i < 9; i++ {
		if !g.res[8][i] {
			g.set(8, i, false)
		}
		if !g.res[i][8] {
			g.set(i, 8, false)
		}
	}
	for i := 0; i < 8; i++ {
		if !g.res[8][n-1-i] {
			g.set(8, n-1-i, false)
		}
		if !g.res[n-1-i][8] {
			g.set(n-1-i, 8, false)
		}
	}
	if v >= 7 {
		bits := bch(v, 0x1f25, 18, 6)
		for i := 0; i < 18; i++ {
			dark := bits>>i&1 == 1
			g.set(i/3, n-11+i%3, dark)
			g.set(n-11+i%3, i/3, dark)
		}
	}
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

func qrPlace(g *qrGrid, words []byte, v int) {
	n := qrSize(v)
	bit, up := 0, true
	for right := n - 1; right >= 1; right -= 2 {
		pair := right
		if right == 6 {
			pair = 5
		}
		for step := 0; step < n; step++ {
			row := step
			if up {
				row = n - 1 - step
			}
			for _, col := range []int{pair, pair - 1} {
				if g.res[row][col] {
					continue
				}
				g.mod[row][col] = bit>>3 < len(words) && words[bit>>3]>>(7-bit&7)&1 == 1
				bit++
			}
		}
		up = !up
		if right == 6 {
			right--
		}
	}
}

var qrMasks = [8]func(r, c int) bool{
	func(r, c int) bool { return (r+c)%2 == 0 },
	func(r, c int) bool { return r%2 == 0 },
	func(r, c int) bool { return c%3 == 0 },
	func(r, c int) bool { return (r+c)%3 == 0 },
	func(r, c int) bool { return (r/2+c/3)%2 == 0 },
	func(r, c int) bool { return r*c%2+r*c%3 == 0 },
	func(r, c int) bool { return (r*c%2+r*c%3)%2 == 0 },
	func(r, c int) bool { return ((r+c)%2+r*c%3)%2 == 0 },
}

func qrApply(g *qrGrid, mask int) [][]bool {
	out := make([][]bool, len(g.mod))
	for r, row := range g.mod {
		out[r] = make([]bool, len(row))
		for c, dark := range row {
			out[r][c] = dark
			if !g.res[r][c] {
				out[r][c] = dark != qrMasks[mask](r, c)
			}
		}
	}
	return out
}

func qrPenalty(m [][]bool) int {
	n := len(m)
	score := 0
	run := func(get func(i, j int) bool) {
		for i := 0; i < n; i++ {
			length := 1
			for j := 1; j < n; j++ {
				if get(i, j) == get(i, j-1) {
					length++
				} else {
					if length >= 5 {
						score += length - 2
					}
					length = 1
				}
			}
			if length >= 5 {
				score += length - 2
			}
		}
	}
	run(func(i, j int) bool { return m[i][j] })
	run(func(i, j int) bool { return m[j][i] })
	for r := 0; r < n-1; r++ {
		for c := 0; c < n-1; c++ {
			f := m[r][c]
			if f == m[r][c+1] && f == m[r+1][c] && f == m[r+1][c+1] {
				score += 3
			}
		}
	}
	finderish := []bool{true, false, true, true, true, false, true}
	scan := func(cells []bool) {
		clear := func(from, to int) bool {
			for i := from; i < to; i++ {
				if cells[i] {
					return false
				}
			}
			return true
		}
		for i := 0; i+7 <= n; i++ {
			ok := true
			for k, want := range finderish {
				ok = ok && cells[i+k] == want
			}
			if !ok {
				continue
			}
			if i >= 4 && clear(i-4, i) {
				score += 40
			}
			if i+11 <= n && clear(i+7, i+11) {
				score += 40
			}
		}
	}
	col := make([]bool, n)
	dark := 0
	for i := 0; i < n; i++ {
		scan(m[i])
		for r := 0; r < n; r++ {
			col[r] = m[r][i]
			if m[i][r] {
				dark++
			}
		}
		scan(col)
	}
	percent := float64(dark*100) / float64(n*n)
	return score + int(math.Floor(math.Abs(percent-50)/5))*10
}

// qrMatrix is qr.ts · qrMatrix (level M), nil when the text is too long.
func qrMatrix(text string) [][]bool {
	const l qrLevel = 'M'
	v := 0
	for x := 1; x <= qrMaxVersion; x++ {
		if len(text) <= qrCapacity(x, l) {
			v = x
			break
		}
	}
	if v == 0 {
		return nil
	}
	n := qrSize(v)
	g := &qrGrid{}
	for i := 0; i < n; i++ {
		g.mod = append(g.mod, make([]bool, n))
		g.res = append(g.res, make([]bool, n))
	}
	qrFunctions(g, v)
	qrPlace(g, qrFinal(qrData(text, v, l), v, l), v)
	best, bestScore := 0, math.MaxInt
	for mask := 0; mask < 8; mask++ {
		cand := qrApply(g, mask)
		cand[n-8][8] = false
		if v >= 7 {
			for i := 0; i < 18; i++ {
				cand[i/3][n-11+i%3] = false
				cand[n-11+i%3][i/3] = false
			}
		}
		if s := qrPenalty(cand); s < bestScore {
			best, bestScore = mask, s
		}
	}
	m := qrApply(g, best)
	bits := bch(qrLevelBits[l]<<3|best, 0x537, 15, 5) ^ 0x5412
	for i := 0; i < 15; i++ {
		dark := bits>>i&1 == 1
		switch {
		case i < 6:
			m[i][8] = dark
		case i == 6:
			m[7][8] = dark
		case i == 7:
			m[8][8] = dark
		case i == 8:
			m[8][7] = dark
		default:
			m[8][14-i] = dark
		}
		if i < 8 {
			m[8][n-1-i] = dark
		} else {
			m[n-15+i][8] = dark
		}
	}
	m[n-8][8] = true
	return m
}

// qrSVG draws the matrix as PairPhoneSheet.tsx · Qr does: four quiet modules, black on white.
func qrSVG(m [][]bool) string {
	span := len(m) + 8
	var b strings.Builder
	b.WriteString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ` + strconv.Itoa(span) + " " + strconv.Itoa(span) +
		`" width="` + strconv.Itoa(span*8) + `" height="` + strconv.Itoa(span*8) + `" shape-rendering="crispEdges"><rect width="` +
		strconv.Itoa(span) + `" height="` + strconv.Itoa(span) + `" fill="#ffffff"/><path fill="#000000" d="`)
	for r, row := range m {
		for c, dark := range row {
			if dark {
				b.WriteString("M" + strconv.Itoa(c+4) + " " + strconv.Itoa(r+4) + "h1v1h-1z")
			}
		}
	}
	b.WriteString(`"/></svg>`)
	return b.String()
}
