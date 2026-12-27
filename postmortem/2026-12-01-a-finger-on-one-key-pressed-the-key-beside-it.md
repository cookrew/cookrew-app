# A finger on one key pressed the key beside it

## Seen

On a phone, with a finger only; a mouse on the same page pressed the right key every time.

- 12-01: a tap on a face of the bar opened the agents pill, and a tap between two faces opened
  a face's card.
- 12-27, in 0.8.378: a tap on the right third of the capsule's Agents icon opened Artifacts,
  on the released page; measured in a test window, the same on other keys whose press area had
  just been made larger than the key (`native/app/hit_slop.go`).
- 12-27, measured (a mouse and a finger at 25 points of each of 268 keys on a phone): the
  model's line in an agent's head and a page's address did nothing under a finger on most of
  their words, and the top edge of an artifact's card under a turn pressed the reply over it.

## Cause

MyGo aims a finger that lands on nothing at the nearest thing that takes a press, up to 14
points off, trying to the right first (`ui/touch.go` · `nearestPressable`). Whether the finger
is on nothing is asked of the innermost element under it alone: a picture or a word drawn
inside a pressable counts as nothing, though the pressable round it would take the press.

It goes wrong where what is drawn covers its pressable nearly to its edge, and beside it stands:

1. another key: the bar's faces (12-01); a slop key, whose drawn key covered all of the clear
   box that takes its press but 3 points, 7 points left of the next key's box (12-27);
2. a band that drags: the head of a card. The finger goes to the band, and the tap does nothing.

## Why nothing caught it

- Every test of the slop pressed with `ClickAt`, which is a mouse, and a mouse is not aimed.
  The measurement behind the change read press areas off the accessibility tree, and the first
  trial of the released build was a mouse in a browser: the same.
- The fix of 12-01 had no report: its rule was in a commit message and one test's comment.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `7019caf36` | what the bar's faces only draw ignores the pointer | 0.7.0 |
| `8b83f837a` | a key drawn in a slop box is drawn through `slopFace`, which ignores input | 0.8.383 |
| `77b223934` | so are the words of the model's line and of a page's address, and an artifact card's picture | 0.8.385 |

## What holds it now

- `native/app/hit_slop_finger_test.go`: a finger at every point of two keys side by side; a
  finger and a mouse over each key named above, on each way in; and the sources are read, so
  that a new slop key drawn without `slopFace` fails.
- `native/app/touch_aim_test.go`: the bar's faces, its sliver and its pill.

Not covered: every other pressable with words inside it: a finger on them is still aimed, and
misses where a smaller key or a band that drags stands within 14 points.

## If you see it again

- Press with `FingerDown` and `FingerUp` in a test (`fingerOwns` compares a finger with a mouse
  over a key), and with an emulated touch screen on the web console: a mouse never shows it.
- Find what is innermost under the finger. If it only draws, give it `IgnoreInput(true)`.
- Not this bug: a pressed key is drawn 3% smaller, and a press on the rim that took away
  clicked nothing, by a mouse too. Its give now holds that edge (`tap_feel.go` · `tapGiveHolds`).
