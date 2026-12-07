//go:build race

package app

// testSlow stretches the tests' quiet windows under the race detector, where
// every goroutine hop runs several times slower: a read that has not landed is
// not a read that will never land.
const testSlow = 4

// raceOn: this is the -race build (see pixelGoldens in parity_test.go).
const raceOn = true
