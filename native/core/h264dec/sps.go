package h264dec

// THE PICTURE'S SIZE, FROM ITS SPS (H.264 · 7.3.2.1.1). Android's MediaCodec
// is configured with a width and a height before it sees a byte of the
// stream; the size the stream itself declares is the one that is right.

// bits reads an RBSP most significant bit first; bad once it ran out.
type bits struct {
	b   []byte
	pos int
	bad bool
}

func (r *bits) u(n int) uint32 {
	var v uint32
	for i := 0; i < n; i++ {
		if r.pos>>3 >= len(r.b) {
			r.bad = true
			return 0
		}
		v = v<<1 | uint32(r.b[r.pos>>3]>>(7-uint(r.pos&7))&1)
		r.pos++
	}
	return v
}

// ue is an unsigned Exp-Golomb code.
func (r *bits) ue() uint32 {
	zeros := 0
	for r.u(1) == 0 {
		if r.bad || zeros >= 31 {
			r.bad = true
			return 0
		}
		zeros++
	}
	return 1<<uint(zeros) - 1 + r.u(zeros)
}

// se is a signed Exp-Golomb code.
func (r *bits) se() int32 {
	k := r.ue()
	if k&1 == 1 {
		return int32(k/2 + 1)
	}
	return -int32(k / 2)
}

// rbsp takes the emulation prevention bytes out of a NAL's payload (00 00 03 → 00 00).
func rbsp(nal []byte) []byte {
	out := make([]byte, 0, len(nal))
	zeros := 0
	for _, c := range nal {
		if zeros >= 2 && c == 3 {
			zeros = 0
			continue
		}
		if c == 0 {
			zeros++
		} else {
			zeros = 0
		}
		out = append(out, c)
	}
	return out
}

// skipScalingList reads past one scaling list of n entries.
func (r *bits) skipScalingList(n int) {
	last, next := int32(8), int32(8)
	for i := 0; i < n && !r.bad; i++ {
		if next != 0 {
			next = (last + r.se() + 256) % 256
		}
		if next != 0 {
			last = next
		}
	}
}

// highProfiles carry the chroma format and the scaling matrices in their SPS.
var highProfiles = map[uint32]bool{100: true, 110: true, 122: true, 244: true, 44: true, 83: true, 86: true, 118: true, 128: true, 138: true, 139: true, 134: true, 135: true}

// spsSize is the cropped picture size an SPS NAL (its header byte first) declares.
func spsSize(sps []byte) (w, h int, ok bool) {
	if len(sps) < 4 || sps[0]&0x1f != 7 {
		return 0, 0, false
	}
	r := &bits{b: rbsp(sps[1:])}
	profile := r.u(8)
	r.u(16) // the constraint flags and the level
	r.ue()  // seq_parameter_set_id
	chroma := uint32(1)
	if highProfiles[profile] {
		chroma = r.ue()
		if chroma == 3 {
			r.u(1) // separate_colour_plane_flag
		}
		r.ue() // bit_depth_luma_minus8
		r.ue() // bit_depth_chroma_minus8
		r.u(1) // qpprime_y_zero_transform_bypass_flag
		if r.u(1) == 1 {
			lists := 8
			if chroma == 3 {
				lists = 12
			}
			for i := 0; i < lists && !r.bad; i++ {
				if r.u(1) == 1 {
					if i < 6 {
						r.skipScalingList(16)
					} else {
						r.skipScalingList(64)
					}
				}
			}
		}
	}
	r.ue() // log2_max_frame_num_minus4
	switch r.ue() {
	case 0:
		r.ue() // log2_max_pic_order_cnt_lsb_minus4
	case 1:
		r.u(1)
		r.se()
		r.se()
		n := r.ue()
		if n > 255 {
			return 0, 0, false
		}
		for i := uint32(0); i < n && !r.bad; i++ {
			r.se()
		}
	}
	r.ue() // max_num_ref_frames
	r.u(1) // gaps_in_frame_num_value_allowed_flag
	widthMbs := r.ue() + 1
	heightUnits := r.ue() + 1
	frameOnly := r.u(1)
	if frameOnly == 0 {
		r.u(1) // mb_adaptive_frame_field_flag
	}
	r.u(1) // direct_8x8_inference_flag
	var left, right, top, bottom uint32
	if r.u(1) == 1 {
		left, right, top, bottom = r.ue(), r.ue(), r.ue(), r.ue()
	}
	if r.bad || widthMbs > 1024 || heightUnits > 1024 {
		return 0, 0, false
	}
	unitX, unitY := uint32(1), 2-frameOnly
	if chroma == 1 || chroma == 2 {
		unitX = 2
	}
	if chroma == 1 {
		unitY *= 2
	}
	w = int(widthMbs*16) - int(unitX*(left+right))
	h = int((2-frameOnly)*heightUnits*16) - int(unitY*(top+bottom))
	return w, h, w > 0 && h > 0
}
