package app

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
)

// A machine's gauges as the renderer reads and draws them (shared/machine-gauges.ts ·
// parseMachineGauges, gaugeCells; zoom/gauge-row.tsx). parity/oracle/p2-gauges.mjs
// holds the TS to them.

const (
	p2HighSwapShare     = 0.25
	p2CriticalSwapShare = 0.5
	p2KernelWarn        = 2
	p2KernelCritical    = 4
	p2HighUsedShare     = 0.9
	p2CriticalUsedShare = 0.97
	p2BusyPercent       = 90
	p2DiskLowShare      = 0.1
	p2DiskOutShare      = 0.05

	p2NoReading = "no reading"
	p2NoGPU     = "none"
)

// p2GaugeCell is one cell of the row: share < 0 is no bar.
type p2GaugeCell struct {
	Key, Label, Value, Sub, Tone string
	Share                        float64
}

func (c p2GaugeCell) numberless() bool { return c.Value == p2NoReading || c.Value == p2NoGPU }

// p2GaugeWaiting is gauge-row.tsx · WAITING_CELLS: nothing has answered yet.
var p2GaugeWaiting = []p2GaugeCell{
	{Key: "cpu", Label: "CPU", Value: "…", Tone: "calm", Share: -1},
	{Key: "memory", Label: "MEM", Value: "…", Tone: "calm", Share: -1},
	{Key: "disk", Label: "DISK", Value: "…", Tone: "calm", Share: -1},
	{Key: "gpu", Label: "GPU", Value: "…", Tone: "calm", Share: -1},
}

// p2Size is machine-gauges.ts · size: a finite number at least 0.
func p2Size(v any) (float64, bool) {
	f, ok := v.(float64)
	return f, ok && !math.IsInf(f, 0) && !math.IsNaN(f) && f >= 0
}

func p2Percent(v any) *float64 {
	if f, ok := p2Size(v); ok && f <= 100 {
		return &f
	}
	return nil
}

// p2ParseGauges is parseMachineGauges: anything that is not a reading is nil.
func p2ParseGauges(raw []byte) *Gauges {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil
	}
	g, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	at, ok := p2Size(g["at"])
	if !ok {
		return nil
	}
	out := &Gauges{At: at, CPUPercent: p2Percent(g["cpuPercent"]), GPUPercent: p2Percent(g["gpuPercent"])}
	if m, ok := g["memory"].(map[string]any); ok {
		used, okU := p2Size(m["usedBytes"])
		total, okT := p2Size(m["totalBytes"])
		if okU && okT && total != 0 {
			out.Memory = &GaugeMemory{UsedBytes: used, TotalBytes: total}
			if s, ok := p2Size(m["swapUsedBytes"]); ok {
				out.Memory.SwapUsedBytes = &s
			}
			if l, ok := p2Size(m["kernelLevel"]); ok {
				out.Memory.KernelLevel = &l
			}
		}
	}
	if d, ok := g["disk"].(map[string]any); ok {
		free, okF := p2Size(d["freeBytes"])
		total, okT := p2Size(d["totalBytes"])
		if okF && okT && total > 0 {
			out.Disk = &GaugeDisk{FreeBytes: free, TotalBytes: total}
		}
	}
	out.GPUAbsent = out.GPUPercent == nil && g["gpuAbsent"] == true
	return out
}

// p2JSNum is JS's String(n) for the numbers these words make (no exponent at these sizes).
func p2JSNum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// p2Fixed is Number.prototype.toFixed: half away from zero on the decimal the double holds.
func p2Fixed(f float64, digits int) string {
	return strconv.FormatFloat(p2RoundJS(f, digits), 'f', digits, 64)
}

// p2RoundJS rounds as toFixed does: the exact decimal of the double, halves away from zero.
func p2RoundJS(f float64, digits int) float64 {
	s := strconv.FormatFloat(f, 'f', 30, 64) // the double's exact digits (enough at these sizes)
	r, _ := strconv.ParseFloat(p2RoundDecimal(s, digits), 64)
	return r
}

// p2RoundDecimal rounds a plain decimal string to digits places, halves up (it is never negative here).
func p2RoundDecimal(s string, digits int) string {
	dot := len(s)
	for i, ch := range s {
		if ch == '.' {
			dot = i
			break
		}
	}
	intPart, frac := s[:dot], ""
	if dot < len(s) {
		frac = s[dot+1:]
	}
	for len(frac) < digits+1 {
		frac += "0"
	}
	keep := []byte(intPart + frac[:digits])
	if frac[digits] >= '5' {
		i := len(keep) - 1
		for ; i >= 0; i-- {
			if keep[i] == '9' {
				keep[i] = '0'
				continue
			}
			keep[i]++
			break
		}
		if i < 0 {
			keep = append([]byte{'1'}, keep...)
		}
	}
	n := len(keep) - digits
	if digits == 0 {
		return string(keep)
	}
	return string(keep[:n]) + "." + string(keep[n:])
}

const (
	p2GiB = 1 << 30
	p2GB  = 1e9
	p2TB  = 1e12
)

func p2Gib(b float64) string {
	r, _ := strconv.ParseFloat(p2Fixed(b/p2GiB, 1), 64)
	return p2JSNum(r)
}

func p2SwapWords(b *float64) string {
	switch {
	case b == nil:
		return "swap " + p2NoReading
	case *b == 0:
		return "swap 0 GB"
	}
	return "swap " + p2Fixed(*b/p2GiB, 1) + " GB"
}

func p2FreeWords(b float64) string {
	if b >= p2TB {
		return p2Fixed(b/p2TB, 1) + " TB free"
	}
	return p2JSNum(math.Floor(b/p2GB+0.5)) + " GB free" // Math.round
}

func p2BusyCell(key, label string, v *float64) p2GaugeCell {
	if v == nil {
		return p2GaugeCell{Key: key, Label: label, Value: p2NoReading, Tone: "calm", Share: -1}
	}
	tone := "calm"
	if *v >= p2BusyPercent {
		tone = "warn"
	}
	return p2GaugeCell{Key: key, Label: label, Value: p2JSNum(math.Floor(*v+0.5)) + "%", Tone: tone, Share: *v / 100}
}

func p2MemoryTone(m *GaugeMemory) string {
	swap, level := 0.0, 0.0
	if m.SwapUsedBytes != nil {
		swap = *m.SwapUsedBytes
	}
	if m.KernelLevel != nil {
		level = *m.KernelLevel
	}
	share := swap / m.TotalBytes
	used := 0.0
	if m.KernelLevel == nil {
		used = m.UsedBytes / m.TotalBytes
	}
	if level >= p2KernelCritical || share >= p2CriticalSwapShare || used >= p2CriticalUsedShare {
		return "hot"
	}
	if level >= p2KernelWarn || share >= p2HighSwapShare || used >= p2HighUsedShare {
		return "warn"
	}
	return "calm"
}

// p2GaugeCells is gaugeCells: always four, CPU MEM DISK GPU.
func p2GaugeCells(g *Gauges) []p2GaugeCell {
	cells := []p2GaugeCell{p2BusyCell("cpu", "CPU", g.CPUPercent)}
	if m := g.Memory; m == nil {
		cells = append(cells, p2GaugeCell{Key: "memory", Label: "MEM", Value: p2NoReading, Tone: "calm", Share: -1})
	} else {
		cells = append(cells, p2GaugeCell{Key: "memory", Label: "MEM", Value: fmt.Sprintf("%s/%s GB", p2Gib(m.UsedBytes), p2Gib(m.TotalBytes)),
			Sub: p2SwapWords(m.SwapUsedBytes), Share: m.UsedBytes / m.TotalBytes, Tone: p2MemoryTone(m)})
	}
	if d := g.Disk; d == nil {
		cells = append(cells, p2GaugeCell{Key: "disk", Label: "DISK", Value: p2NoReading, Tone: "calm", Share: -1})
	} else {
		free := d.FreeBytes / d.TotalBytes
		tone := "calm"
		if free < p2DiskOutShare {
			tone = "hot"
		} else if free < p2DiskLowShare {
			tone = "warn"
		}
		cells = append(cells, p2GaugeCell{Key: "disk", Label: "DISK", Value: p2FreeWords(d.FreeBytes), Share: 1 - free, Tone: tone})
	}
	if g.GPUAbsent {
		cells = append(cells, p2GaugeCell{Key: "gpu", Label: "GPU", Value: p2NoGPU, Tone: "calm", Share: -1})
	} else {
		cells = append(cells, p2BusyCell("gpu", "GPU", g.GPUPercent))
	}
	return cells
}
