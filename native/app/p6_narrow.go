package app

// p6Narrow is ZoomView.tsx's narrow: a stage under 760 wide is a phone's.
func p6Narrow(w float64) bool { return w < 760 }
