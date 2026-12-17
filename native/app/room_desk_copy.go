package app

import "strings"

// The room desk's words, in the language the device is set to (English, or
// Chinese for a zh locale). Every sentence the desk says is here.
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

var roomDeskZH = roomDeskWords{
	Room: "群聊", Close: "关闭群聊", Members: "成员", Canvas: "画布",
	Artifacts: "成果", Agents: "Agents", Waiting: "待你确认",
	Placeholder: "有什么想法？先记下来", Visible: "共享在「%s」· 群里每个人都能看到",
	DraftLocal: "按回车之前，草稿只在你这台设备上", Send: "记下", Sending: "正在记下…", Retry: "重试",
	Reply: "回复", Replying: "回复 @%s", CancelReply: "取消回复",
	HandTo: "交给 Agent", Selected: "已选 %d 条", ClearPick: "清除", Choose: "选中这条", Chosen: "已选中",
	Idea: "随想", You: "你", Empty: "还没有人说话。记下第一条想法吧。", Reading: "正在读取群聊…",
	Offline: "已离线：你写的内容会保留，群聊恢复后自动重发。", Gone: "这条消息已不在群里。",
	PreviewTitle: "交给 Agent", Quoted: "原话", Remove: "删去", What: "要做什么",
	WhatHint: "给 Agent 补充一句要求（可选）", Expect: "期望成果",
	ExpectHint: "例如：报名页、一份短文档", Agent: "执行者", VisibleTo: "「%s」里的每个人可见",
	Start: "开始制作", Submitting: "正在提交…", Handed: "已交给 %s",
	NoAgents:       "这个群里还没有能接任务的 Agent。",
	NoPermission:   "这里只有 @%s 能把事情交给 Agent 或替它做决定。",
	NoWriter:       "这个沙箱暂时不能接任务：它的 Cookrew 需要更新。",
	Changed:        "已经有人处理过了，正在显示最新状态。",
	ArtifactsEmpty: "选几条随想，交给 Agent 试试", AgentsEmpty: "还没有 Agent 在做事。",
	ReviewEmpty: "没有等你确认的事。", BackToChat: "回到群聊",
	Version: "v%d", Compare: "与 v%d 比较", From: "来源", By: "%s 生成", Open: "打开成果", Edit: "继续修改", Accept: "采纳",
	Revise: "提修改", NotNow: "暂不继续", Stop: "停止", RetryTask: "重试", Answer: "回答", AnswerHint: "你的回答",
	ReviseHint: "希望改哪里？", AddContext: "补充上下文", AddContextHint: "Agent 需要知道的事", SendAnswer: "发送",
	Asks: "%s 在问", Decides: "有权限的成员来决定", Next: "接下来",
	NextInput: "Agent 会按你的回答继续。", NextReview: "采纳会保留这个版本；提修改会生成新版本。",
	Handled: "%s · %s · %s",
	State: map[string]string{taskQueued: "排队中", taskRunning: "进行中", taskWaitingInput: "等你回答",
		taskWaitingReview: "等你确认", taskDone: "已完成", taskFailed: "失败", taskCancelled: "已取消"},
	Decision: map[string]string{"answer": "已回答", "accept": "已采纳", "revise": "提了修改", "stop": "已停止", "retry": "已重试"},
	TaskFrom: "已交给任务：%s", Ideas: "%d 条随想", Jump: "查看原消息", OpenArtifact: "打开成果",
	StepFailed: "卡在：%s", Steps: "@%s 发起",
	AcceptIsNotPublish: "采纳不会对外发布。",
}

// roomDeskCopy is the desk's words for a locale tag.
func roomDeskCopy(locale string) *roomDeskWords {
	if strings.HasPrefix(strings.ToLower(locale), "zh") {
		return &roomDeskZH
	}
	return &roomDeskEN
}
