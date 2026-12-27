# A finger on one key pressed the key beside it

## Seen

On a phone, with a finger only; a mouse on the same page pressed the right key every time.

- 12-01: a tap on a face of the bar opened the agents pill, and a tap between two faces opened
  a face's card.
- 12-27, in 0.8.378: a tap on the right third of the capsule's Agents icon opened Artifacts,
  on the released page. With a finger in a test window the same was measured on the bar's
  magnifier (its right edge pressed the account's key) and on other keys whose press area had
  just been made larger than the key (`native/app/hit_slop.go`).

## Cause

MyGo aims a finger that lands on nothing at the nearest thing that takes a press, up to 14
points off, trying to the right first (`ui/touch.go` · `nearestPressable`). Whether the finger
is on nothing is asked of the innermost element under it alone. A picture or a word drawn
inside a pressable takes no press of its own, so a finger on it counts as a finger on nothing,
though the pressable round it would have taken the press.

Mostly the aimed point is still in the same pressable, and nobody notices. It goes wrong where
what is drawn covers its pressable up to a few points of its edge and another one begins there:

1. The bar's faces were covered by their pictures (12-01).
2. A slop key is a clear box that takes the press with the key drawn inside it. The drawn key
   covered all of the box but 3 points on each side, and two keys' boxes meet half way between
   them: 7 points to the right of a finger on the key's right edge is the next key (12-27).

## Why nothing caught it

- Every test of the slop pressed with `ClickAt`, which is a mouse, and a mouse is not aimed.
  The measurement behind the change read press areas off the accessibility tree: the same.
- The first trial of the released build was a mouse in a browser.
- The fix of 12-01 had no report: its rule was in a commit message and one test's comment.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `7019caf36` | what the bar's faces only draw ignores the pointer | 0.7.0 |
| this commit | a key drawn in a slop box is drawn through `slopFace`, which ignores input | after 0.8.382 |

## What holds it now

- `native/app/hit_slop_finger_test.go`: a finger at every point of two keys side by side; the
  capsule's icons, the magnifier and an artifact's head keys on each way in; and the sources
  are read, so that a new slop key drawn without `slopFace` fails.
- `native/app/touch_aim_test.go`: the bar's faces, its sliver and its pill.

Not covered: a pressable that is not a slop key, with words or a picture inside it (a row, a
card). A finger on its words is still aimed, at a smaller key within 14 points if there is one.

## If you see it again

- Press with `FingerDown` and `FingerUp` in a test, and with an emulated touch screen on the
  web console: `ClickAt`, `Click` and a mouse never show it.
- Find what is innermost under the finger. If it only draws, give it `IgnoreInput(true)`.
- Not this bug: a pressed key is drawn 3% smaller (`tap_feel.go`), so a finger lifted on its
  outermost half point is lifted beside it and clicks nothing.
