package app

// The account's sentences, verbatim from the renderer's tables, as a Mac
// reads them (machine-words.ts leaves darwin's tables as written):
//
//	ACCOUNT_COPY   renderer/src/account/account-store.ts
//	PROVIDER_COPY  renderer/src/account/provider-store.ts
//	BROWSER_COPY   renderer/src/account/browser-auth-store.ts
//	REQUEST_COPY   shared/account-requests.ts
//	V3             shared/account-copy.ts · V3_COPY
//	DELETE         shared/account-delete.ts
//	DOING          renderer/src/account/problem.ts
//
// account_copy_oracle_test.go reads the same tables out of the TypeScript and
// fails on any key whose words differ. Words that live inline in a component
// go through lit(file, text), and the same test finds each one in its file.
var accountCopyTable = map[string]string{
	"ACCOUNT_COPY.NO_ACCOUNT":            "Sign in — or create an account. Serve teams and reach this Mac from anywhere. Everything here works without one.",
	"ACCOUNT_COPY.PASSWORD_RULE":         "At least 12 characters. It unlocks Cookrew on this Mac and claims your name on another device. It goes only to cookrew.dev.",
	"ACCOUNT_COPY.USERNAME_FREE":         "Yours to take. Lowercase letters, digits and dashes, 1–32.",
	"ACCOUNT_COPY.USERNAME_INVALID":      "A username is lowercase letters, digits and dashes.",
	"ACCOUNT_COPY.USERNAME_RESERVED":     "acct- is reserved — pick another name.",
	"ACCOUNT_COPY.PASSWORD_WEAK":         "Too easy to guess. Use 12 characters or more; a sentence works.",
	"ACCOUNT_COPY.CONFIRM_MISMATCH":      "These two do not match yet.",
	"ACCOUNT_COPY.NOT_NOW":               "Not now keeps everything local. You can sign in later from the avatar.",
	"ACCOUNT_COPY.SIGNIN_USERNAME_HINT":  "Your username at cookrew.dev.",
	"ACCOUNT_COPY.SIGNIN_PASSWORD_HINT":  "It goes only to cookrew.dev.",
	"ACCOUNT_COPY.ASK_HAVE_CODE":         "Have a code from another device?",
	"ACCOUNT_COPY.ASK_JOIN_TITLE":        "Use this computer with your Cookrew account",
	"ACCOUNT_COPY.ASK_JOIN_LEDE":         "Type the code from your other device, or sign in. Nothing on this computer needs an account.",
	"ACCOUNT_COPY.FIRST_RUN_JOIN_ASK":    "Have Cookrew on another device?",
	"ACCOUNT_COPY.FIRST_RUN_JOIN_HOW":    "On your phone or other Mac: avatar → Devices → NEW DEVICE → A computer.",
	"ACCOUNT_COPY.JOIN_TITLE":            "Join your Cookrew account on this Mac?",
	"ACCOUNT_COPY.JOIN_LEDE":             "This code was minted on a device you are already signed in on. This Mac becomes a device on the account; nothing on the canvas changes.",
	"ACCOUNT_COPY.JOIN_ONCE":             "A code works once, for ten minutes. Every device is told when this Mac joins.",
	"ACCOUNT_COPY.JOIN_GO":               "JOIN",
	"ACCOUNT_COPY.JOIN_CODE_SPENT":       "That code has been used or has expired. Codes work once — mint another on the device you are signed in on: avatar → Devices → NEW DEVICE → A computer.",
	"ACCOUNT_COPY.JOIN_FIELD_LABEL":      "Code from your other device",
	"ACCOUNT_COPY.ADD_A_PHONE":           "Scan this with the phone. It works once, for ten minutes. Every device will be told when the phone joins.",
	"ACCOUNT_COPY.ADD_STEP_UP":           "Type your password to make a code. Adding a machine always asks.",
	"ACCOUNT_COPY.WORKSPACES_NOTE":       "Names and ids only leave this Mac. \"Reachable\" is what cookrew.dev will offer your phone.",
	"ACCOUNT_COPY.NO_SEATS":              "No seats yet.",
	"ACCOUNT_COPY.SESSION_ENDED":         "Your session ended. Type your password once and this carries on.",
	"ACCOUNT_COPY.SESSION_SECOND_FACTOR": "One more step. Prove it is you, and this carries on.",
	"ACCOUNT_COPY.LADDER_JOIN_LEDE":      "is already on another device. Prove it is you and this Mac joins.",
	"ACCOUNT_COPY.LADDER_OVER":           "That sign-in was dropped. Type your password again.",
	"ACCOUNT_COPY.LOCKED_WHY":            "Locked while you were away. Your agents kept working.",
	"ACCOUNT_COPY.REGISTRY_DOWN":         "cookrew.dev did not answer, so this name cannot be checked yet. Nothing local stops.",
	"ACCOUNT_COPY.REGISTRY_NO_V2":        "cookrew.dev is not ready for passwords yet — nothing changes until it is.",
	"ACCOUNT_COPY.LEGACY_KEEP_SERVING":   "Not now keeps this Mac serving under the name it has. You can set the password later from the avatar.",

	"PROVIDER_COPY.WAITING": "Finish in your browser. This sheet will carry on by itself.",
	// The SECURITY tab's links (m17_links.go · provider-store.ts).
	"PROVIDER_COPY.LOST_PROVIDER":     "Lost access to your provider?",
	"PROVIDER_COPY.LOST_PROVIDER_WHY": "A recovery code stands in for it while you link a new one. The code is spent even if you cancel.",
	"PROVIDER_COPY.LOCK_WAITS_TYPE":   "The lock is off on this Mac until your account password is typed here once.",
	"PROVIDER_COPY.LOCK_WAITS_SET":    "The lock is off on this Mac until your account has a password. Set one above.",
	"PROVIDER_COPY.ALREADY_HAVE":      "Already have a Cookrew account? Sign in with your password, then link this from Security.",
	"PROVIDER_COPY.HANDLE_WHY":        "This is your name on Cookrew. It does not have to match, and it stays yours if you ever unlink.",
	"PROVIDER_COPY.HANDLE_TITLE":      "Choose your Cookrew name",
	"PROVIDER_COPY.SESSION_ENDED":     "Your session ended. Sign in with your provider once and this carries on.",
	"PROVIDER_COPY.STEP_UP":           "Your browser will open so your provider can confirm it is you.",
	"PROVIDER_COPY.LADDER_OVER":       "That sign-in was dropped. Start it again.",

	"BROWSER_COPY.WAITING":       "Continue in your browser.",
	"BROWSER_COPY.WAITING_WHY":   "Finish there and this carries on by itself.",
	"BROWSER_COPY.SIGN_IN":       "SIGN IN IN YOUR BROWSER",
	"BROWSER_COPY.CREATE":        "CREATE IN YOUR BROWSER",
	"BROWSER_COPY.RESUME":        "SIGN IN AGAIN IN YOUR BROWSER",
	"BROWSER_COPY.SIGN_IN_LEDE":  "Your browser opens the Cookrew sign-in page: a password, a passkey or a provider. What you type there never reaches this app.",
	"BROWSER_COPY.CREATE_LEDE":   "Your browser opens the Cookrew sign-in page to choose your name and how you sign in.",
	"BROWSER_COPY.SESSION_ENDED": "Your session ended. Sign in once in your browser and this carries on.",

	"REQUEST_COPY.JOIN_KIND":     "Sign-in",
	"REQUEST_COPY.OVER_APPROVED": "approved here",
	"REQUEST_COPY.OVER_DENIED":   "denied here",
	"REQUEST_COPY.CHIP_DONE":     "DONE",
	"REQUEST_COPY.CHIP_NOT_ME":   "NOT ME",
	"REQUEST_COPY.APPROVE":       "APPROVE",
	"REQUEST_COPY.DENY":          "DENY",
	"REQUEST_COPY.NOT_ME":        "NOT ME",
	"REQUEST_COPY.TAB":           "REQUESTS",
	"REQUEST_COPY.TRIES_LEFT":    "{n} tries left.",
	"REQUEST_COPY.TRIES_ONE":     "One try left.",
	"REQUEST_COPY.TRIES_NONE":    "That sign-in is over. It can be started again on the other device.",

	"V3.d9.signin.lede":            "A username and a password. This Mac becomes a device on your account.",
	"V3.d9.create.lede":            "This Mac becomes your first device. A username and a password — nothing else is asked for.",
	"V3.d9.crossing.taken":         "@{handle} already exists — sign in with your password.",
	"V3.d9.crossing.retired":       "@{handle} cannot be used. Choose another name.",
	"V3.d9.crossing.taken-primary": "SIGN IN AS @{handle}",
	"V3.d9.crossing.unknown":       "There is no @{handle} yet — take it now.",
	"V3.d4.env-override":           "This launch names @{env}. Your account is @{handle}, and the account is the name — the launch setting is a development override.",
	"V3.d11.join-row":              "What number is on that Mac?",
	"V3.d11.join-lead":             "{device} wants to join @{handle}",
	"V3.d14.moved":                 "{door} moved to {device}. This Mac stopped serving it.",
	"V3.d11.join-done":             "{device} joined @{handle}",
	"V3.d11.denied":                "A sign-in as @{handle} was denied on {device}",
	"V3.d11.empty":                 "Nothing is waiting. Devices asking to join land here.",
	"V3.d11.footer":                "APPROVE needs the number. NOT ME signs every other device out and locks the password until you change it.",
	"V3.d12.revoke":                "The {device} stops opening this account within a minute — here, at every door, and on every Mac's Wi-Fi. Anything it asked for is dropped.",
	"V3.d12.revoke.lan-pending":    "The {device} stops opening this account within a minute — here and at every door. On this Mac it keeps working on this Wi-Fi until you run `cookrew mobile --rotate`, which re-pairs every phone.",
	"V3.d12.sign-out":              "This Mac leaves @{handle}. Everything on the canvas stays. The doors it serves go offline until it signs in again.",
	"V3.d12.last-device":           "This is the last device on @{handle} — add another first, or the account has no way back in.",
	"V3.d12.last-device.unnamed":   "This is the last device on the account — add another first, or there is no way back in.",
	"V3.d12.add-a-mac":             "Open Cookrew on the new Mac and type this. It works once, for ten minutes. Every device will be told when the Mac joins.",

	"DELETE.WARNING": "This cannot be undone. Nothing here can bring the account back.",

	"DOING.PROFILE":        "Your account could not be read from cookrew.dev",
	"DOING.DEVICES":        "The devices on your account could not be read",
	"DOING.REVOKE":         "That device could not be revoked",
	"DOING.SIGN_OUT":       "This Mac could not sign out",
	"DOING.DELETE_ACCOUNT": "Your account could not be deleted",
	"DOING.FORGET":         "That phone could not be forgotten",
	"DOING.DISPLAY_NAME":   "That name could not be saved",
	"DOING.CLAIM":          "That username could not be claimed",
	"DOING.SIGN_IN":        "This Mac could not sign in",
	"DOING.JOIN":           "This Mac could not join the account",
	"DOING.JOIN_CODE":      "A code for the other machine could not be made",
	"DOING.DECIDE":         "That answer did not reach cookrew.dev",
	"DOING.SEATS":          "The seats on your account could not be read",
	"DOING.SEAT":           "That seat could not be changed",

	"SEATS.UNPUBLISHED": "This door is not on cookrew.dev yet, so it has no seats. Serve it on the relay first.",
}

// DELETE_ACCOUNT_TAKES and DELETE_ACCOUNT_KEEPS (shared/account-delete.ts).
var (
	deleteAccountTakes = []string{
		"Your password, passkeys, authenticator, recovery codes and linked sign-in providers.",
		"Every device and session on the account. Each one is signed out at once.",
		"Your desktops, their addresses and the certificates cookrew.dev holds for them.",
		"Your team listings and doors. Anyone holding a seat at your teams loses it, paid or not, and any refund is between you and them.",
		"Your seats at other teams, your stars, your requests, your payout address and any older key record.",
	}
	deleteAccountKeeps = []string{
		"Your username stays reserved so nobody can pose as you, and it can never be claimed again. The account file keeps only a one-way digest of it.",
		"Records of bought seats, with the buyer’s username, the payment reference and the time, and preset purchase receipts. Sellers and buyers need them for their accounts.",
		"Presets you published and their log entries, which are permanent and keep your name as their author.",
		"Certificates already in public certificate logs, and server logs and daily counts, which age out on their own.",
	}
)

// providerRefusals is provider-store.ts · REFUSALS.
var providerRefusals = map[string]string{
	"wrong_identity":    "That account is not the one on this Mac. Use the one you signed in with here.",
	"link_taken":        "That account is already linked to another Cookrew account.",
	"link_exists":       "A different account from this provider is linked here. Remove it first.",
	"link_paused":       "This sign-in was reported as “not me”, so it is paused. Link it again from a signed-in device.",
	"last_sign_in":      "This is the only way into the account. Add another before removing it.",
	"ticket_gone":       "That took too long, so it was dropped. Sign in again.",
	"provider_down":     "The provider did not answer. Try again in a moment.",
	"provider_required": "Sign in with your provider again to do this.",
	"expired":           "That took too long, so it was dropped. Start it again.",
	"locked":            "Unlock Cookrew first.",
	"weak_passcode":     "Use 6 characters or more.",
	"bad_credentials":   "That is not it.",
}

// cp is one sentence of the tables above; a key nobody wrote is a test failure, not a blank.
func cp(key string) string { return accountCopyTable[key] }

// lit is a word a component writes inline; the oracle test finds text in file.
func lit(file, text string) string { _ = file; return text }
