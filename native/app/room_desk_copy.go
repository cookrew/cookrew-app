package app

// The room desk's words, in English. Every sentence the desk says is here.
type roomDeskWords struct {
	Room, Close, Members, Canvas                           string
	Artifacts, Agents, Waiting                             string
	Placeholder, Visible, DraftLocal, Send, Sending, Retry string
	Reply, Replying, CancelReply                           string
	HandTo, Selected, ClearPick, Choose, Chosen            string
	Idea, You, Empty, Reading, Offline, Gone               string
	PreviewTitle, Quoted, Remove, What, WhatHint, Expect   string
	ExpectHint, Agent, VisibleTo, Start, Submitting        string
	Handed, NoAgents, NoPermission, NoWriter, Changed      string
	ArtifactsEmpty, AgentsEmpty, ReviewEmpty, BackToChat   string
	Version, Compare, From, By, Open, Edit, Accept         string
	Revise, NotNow, Stop, RetryTask, Answer, AnswerHint    string
	ReviseHint, AddContext, AddContextHint, SendAnswer     string
	Asks, Decides, Next, NextInput, NextReview, Handled    string
	State                                                  map[string]string
	Decision                                               map[string]string
	TaskFrom, Ideas, Jump, OpenArtifact, StepFailed, Steps string
	AcceptIsNotPublish                                     string
}

var roomDeskEN = roomDeskWords{
	Room: "Room", Close: "Close the room", Members: "Members", Canvas: "Canvas",
	Artifacts: "Artifacts", Agents: "Agents", Waiting: "Waiting for you",
	Placeholder: "What’s on your mind? Jot it down first", Visible: "Shared in %s · everyone in this room sees it",
	DraftLocal: "Your draft stays on this device until you press Enter", Send: "Post", Sending: "Posting…", Retry: "Retry",
	Reply: "Reply", Replying: "Replying to @%s", CancelReply: "Cancel reply",
	HandTo: "Hand to Agent", Selected: "%d chosen", ClearPick: "Clear", Choose: "Choose this line", Chosen: "Chosen",
	Idea: "Idea", You: "you", Empty: "Nothing said yet. Jot the first idea.", Reading: "Reading the room…",
	Offline: "Offline: what you write is kept and sent again when the room is back.", Gone: "This line is no longer in the room.",
	PreviewTitle: "Hand to an agent", Quoted: "Their own words", Remove: "Leave out", What: "What to do",
	WhatHint: "One more sentence for the agent (optional)", Expect: "Expected result",
	ExpectHint: "e.g. a sign-up page, a short doc", Agent: "Agent", VisibleTo: "Visible to everyone in %s",
	Start: "Start making", Submitting: "Submitting…", Handed: "Handed to %s",
	NoAgents:       "No agent in this room can take tasks yet.",
	NoPermission:   "Only @%s can hand work to agents or decide for them here.",
	NoWriter:       "This sandbox cannot take tasks yet: its Cookrew needs updating.",
	Changed:        "Someone already handled this. Showing the latest.",
	ArtifactsEmpty: "Choose a few ideas and hand them to an agent to try.", AgentsEmpty: "No agent is working on anything yet.",
	ReviewEmpty: "Nothing is waiting for you.", BackToChat: "Back to the conversation",
	Version: "v%d", Compare: "Compare with v%d", From: "From", By: "by %s", Open: "Open", Edit: "Keep editing", Accept: "Accept",
	Revise: "Request changes", NotNow: "Not now", Stop: "Stop", RetryTask: "Retry", Answer: "Answer", AnswerHint: "Your answer",
	ReviseHint: "What should change?", AddContext: "Add context", AddContextHint: "Something the agent should know", SendAnswer: "Send",
	Asks: "%s asks", Decides: "Anyone who may act here decides", Next: "Next",
	NextInput: "The agent continues with your answer.", NextReview: "Accepting keeps this version; changes make a new one.",
	Handled: "%s · %s · %s",
	State: map[string]string{taskQueued: "Queued", taskRunning: "Working", taskWaitingInput: "Needs your answer",
		taskWaitingReview: "Waiting for review", taskDone: "Done", taskFailed: "Failed", taskCancelled: "Cancelled"},
	Decision: map[string]string{"answer": "answered", "accept": "accepted", "revise": "asked for changes", "stop": "stopped", "retry": "retried"},
	TaskFrom: "In a task: %s", Ideas: "%d ideas", Jump: "Show the original line", OpenArtifact: "Open the artifact",
	StepFailed: "Stuck: %s", Steps: "Requested by @%s",
	AcceptIsNotPublish: "Accepting does not publish anything.",
}

// roomDeskCopy is the desk's words. English only for now: the product's Chinese wording is not settled.
func roomDeskCopy() *roomDeskWords {
	return &roomDeskEN
}
