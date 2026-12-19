package console

// memKV is a tab's sessionStorage for one case (it lived beside the invite
// token's React oracle, which went with the renderer).
type memKV map[string]string

func (m memKV) Get(k string) (string, bool) { v, ok := m[k]; return v, ok }
func (m memKV) Set(k, v string) error       { m[k] = v; return nil }
func (m memKV) Remove(k string)             { delete(m, k) }
func (m memKV) Keys() []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}
