# The chat cannot be scrolled up from its end, or its end slides under the keyboard

## Seen

- 12-04: a transcript in full view did not scroll up from its foot, by touchpad or wheel.
- 12-17: the same in the chat page's feed, which was new code.
- 12-19: on a phone, the keyboard covered the last turns of the feed, for a reader who was
  not quite at the end. The same day, the same in full view.

Four fixes in fifteen days for one idea: "stay at the end while the reader is there".

## Cause

1. **"Near the end" was asked every frame.** A view within a few dozen points of its foot
   was put back on the foot. A touchpad moves a few points a frame, so each small step up
   was taken back before the next one came.
2. **Writing the position is itself an act.** The foot was written every frame, and MyGo
   reads any write as the app taking the scroll over. That ended a wheel's glide before it
   moved anything.
3. **Two views, two copies of the rule.** The full view was fixed on 12-04. The feed was
   written later with the first mistake in it again. The keyboard fix then had to be made
   in both as well.

## Why nothing caught it

No test scrolled by a touchpad's small steps; a large step does get away from the foot. The
fix of 12-04 brought such a test for the full view. The feed, written after it, had none.

## Fix

| commit | what it does | first version |
| --- | --- | --- |
| `046509c25` | full view: any move up lets go of the foot, only a move down takes it again; the foot is written only when the view is off it | 0.7.5 |
| `d09465d27` | feed: the same rule. That version of the feed was taken back 16 minutes later (`e53b9025a`) | none: 0.8.88 was never published, and 0.8.89 has the revert |
| `12479a51c` | feed: when its height changes, what stood at the foot stays there (`keepFootY`) | 0.8.145 |
| `cc9b2a412` | full view: the same, with the same helper | 0.8.146 |

Today the feed goes to its end when something new was said, or a block grew, while the reader
stood on it (`chatFootGrew`): never because the end is only near.

## What holds it now

`TestTranscriptScrollsUpFromTheFoot` and `TestTranscriptKeyboardKeepsTheFoot`
(`native/app/chat_scroll_test.go`), `TestPhoneKeyboardLiftsTheFeedOffTheEnd` and
`TestKeepFootY` (`native/app/prompt_caret_test.go`). Small steps up from the feed's
foot: `TestChatFeedSmallStepsLeaveTheFoot` (`native/app/agents_chat_bounce_test.go`).

## If you see it again

- Test with steps of 2 to 4 points a frame, never one jump.
- Look for a condition on the distance to the end that runs on every frame, and for a
  scroll position written when nothing changed.
- A new view that follows its end: use the rule of `chat_page.go`, do not write another.
