//go:build darwin && cgo

package main

/*
#cgo LDFLAGS: -framework Security -framework CoreFoundation
#include <Security/Security.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdlib.h>

static CFStringRef kc_string(const char *s) {
	return CFStringCreateWithCString(NULL, s, kCFStringEncodingUTF8);
}

static OSStatus kc_get(const char *service, const char *account, void **bytes, long *len) {
	CFStringRef svc = kc_string(service), acct = kc_string(account);
	const void *keys[] = { kSecClass, kSecAttrService, kSecAttrAccount, kSecReturnData, kSecMatchLimit };
	const void *vals[] = { kSecClassGenericPassword, svc, acct, kCFBooleanTrue, kSecMatchLimitOne };
	CFDictionaryRef query = CFDictionaryCreate(NULL, keys, vals, 5, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	CFTypeRef found = NULL;
	OSStatus status = SecItemCopyMatching(query, &found);
	CFRelease(query);
	CFRelease(svc);
	CFRelease(acct);
	if (status == errSecSuccess && found != NULL) {
		CFDataRef data = (CFDataRef)found;
		*len = (long)CFDataGetLength(data);
		*bytes = malloc((size_t)*len);
		if (*bytes != NULL) CFDataGetBytes(data, CFRangeMake(0, *len), (UInt8 *)*bytes);
		CFRelease(found);
	}
	return status;
}

// kc_put writes the item, replacing a value an earlier run left (errSecDuplicateItem).
static OSStatus kc_put(const char *service, const char *account, const void *bytes, long len) {
	CFStringRef svc = kc_string(service), acct = kc_string(account);
	CFDataRef data = CFDataCreate(NULL, (const UInt8 *)bytes, (CFIndex)len);
	const void *addKeys[] = { kSecClass, kSecAttrService, kSecAttrAccount, kSecValueData, kSecAttrAccessible };
	const void *addVals[] = { kSecClassGenericPassword, svc, acct, data, kSecAttrAccessibleWhenUnlocked };
	CFDictionaryRef item = CFDictionaryCreate(NULL, addKeys, addVals, 5, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	OSStatus status = SecItemAdd(item, NULL);
	CFRelease(item);
	if (status == errSecDuplicateItem) {
		const void *queryKeys[] = { kSecClass, kSecAttrService, kSecAttrAccount };
		const void *queryVals[] = { kSecClassGenericPassword, svc, acct };
		CFDictionaryRef query = CFDictionaryCreate(NULL, queryKeys, queryVals, 3, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
		const void *setKeys[] = { kSecValueData };
		const void *setVals[] = { data };
		CFDictionaryRef attributes = CFDictionaryCreate(NULL, setKeys, setVals, 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
		status = SecItemUpdate(query, attributes);
		CFRelease(attributes);
		CFRelease(query);
	}
	CFRelease(data);
	CFRelease(svc);
	CFRelease(acct);
	return status;
}

static OSStatus kc_delete(const char *service, const char *account) {
	CFStringRef svc = kc_string(service), acct = kc_string(account);
	const void *keys[] = { kSecClass, kSecAttrService, kSecAttrAccount };
	const void *vals[] = { kSecClassGenericPassword, svc, acct };
	CFDictionaryRef query = CFDictionaryCreate(NULL, keys, vals, 3, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
	OSStatus status = SecItemDelete(query);
	CFRelease(query);
	CFRelease(svc);
	CFRelease(acct);
	return status;
}
*/
import "C"

import (
	"errors"
	"fmt"
	"unsafe"
)

// THE KEYCHAIN, AS THE APP ITSELF (shell_secrets.go). Read through the
// Keychain API, not the `security` tool: the CLI is another program, and the
// keychain stops it at a prompt every time — measured on macOS 26, even with
// this app listed as the item's trusted app. The API is this app, so the item
// it makes is one it reads back without asking, and `security` still stops at
// a prompt: an agent must go through `cookrew secret`, as secrets-store.ts says.

// keychainAPIRead is the item's value, or an error naming what the keychain said.
func keychainAPIRead(service, account string) ([]byte, error) {
	svc, acct := C.CString(service), C.CString(account)
	defer C.free(unsafe.Pointer(svc))
	defer C.free(unsafe.Pointer(acct))
	var bytes unsafe.Pointer
	var length C.long
	status := C.kc_get(svc, acct, &bytes, &length)
	if status == C.errSecItemNotFound {
		return nil, errNoKeychainItem
	}
	if status != C.errSecSuccess {
		return nil, fmt.Errorf("the keychain answered %d", int(status))
	}
	if bytes == nil {
		return nil, errors.New("the keychain gave no value")
	}
	defer C.free(bytes)
	return C.GoBytes(bytes, C.int(length)), nil
}

// keychainAPIAdd makes the item (or replaces its value), readable by this app without a prompt.
func keychainAPIAdd(service, account string, secret []byte) error {
	if len(secret) == 0 {
		return errors.New("nothing to keep")
	}
	svc, acct := C.CString(service), C.CString(account)
	defer C.free(unsafe.Pointer(svc))
	defer C.free(unsafe.Pointer(acct))
	status := C.kc_put(svc, acct, unsafe.Pointer(&secret[0]), C.long(len(secret)))
	if status != C.errSecSuccess {
		return fmt.Errorf("the keychain refused the item (%d)", int(status))
	}
	return nil
}

// keychainAPIDelete removes the item; a missing one is not an error.
func keychainAPIDelete(service, account string) error {
	svc, acct := C.CString(service), C.CString(account)
	defer C.free(unsafe.Pointer(svc))
	defer C.free(unsafe.Pointer(acct))
	if status := C.kc_delete(svc, acct); status != C.errSecSuccess && status != C.errSecItemNotFound {
		return fmt.Errorf("the keychain answered %d", int(status))
	}
	return nil
}

var errNoKeychainItem = errors.New("the keychain has no such item")
