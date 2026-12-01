//go:build !(js && wasm)

package app

// M17: off a page there is nothing to notify (push is the console's, in a browser).

type m17PushEnvState struct {
	notification  bool
	serviceWorker bool
	pushManager   bool
	ios           bool
	standalone    bool
	permission    string
	endpoint      string
}

func m17PushEnvNow() m17PushEnvState      { return m17PushEnvState{permission: "denied"} }
func m17PushSubscriptionEndpoint() string { return "" }
func m17PushSubscribe([]byte) (string, map[string]string, error) {
	return "", nil, errPushNoBrowser
}
func m17PushUnsubscribe()     {}
func m17PushLabelNow() string { return "Browser" }
