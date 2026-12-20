package app

// ONE TROOP OF PETS, WHATEVER IT CARRIES (pets/PetTroop.tsx): round faces in
// a column down a side of the window, the agents on the right, the browsers
// and notes on the left. Rest the pointer on a face and its name slides out;
// click it and its card opens beside it; click it again and it opens in full.
// The grip tucks the troop into one coin, "+N" shows everyone else, a drag
// moves it (and it remembers where). A card stays until a press outside
// (unless it holds a draft), Escape or its ×.
//
// The renderer mounts its troops only off the stage (App.tsx · view !==
// 'stage'), and the stage is its only view: today no troop is on screen. So
// the MyGo window does not draw one either; petTroopView is the troop for
// whoever mounts it (pet_troop_test.go draws it on the demo cast).

// petControls is what a card's content may do to its frame (CardControls).
type petControls struct {
	Draft func(text string)
	Open  func()
	Close func()
}
