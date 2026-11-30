#include "window-operation.h"

#include <ApplicationServices/ApplicationServices.h>
#include <dlfcn.h>
#include <stdio.h>
#include <time.h>

// AX exposes no public CG window ID. Match the exact ID at runtime or refuse
// the operation. Titles, focus and identical frames cannot identify a window.
typedef AXError (*AXWindowNumber)(AXUIElementRef, CGWindowID *);

typedef struct {
    const Request *request;
    AXWindowNumber window_number;
    AXUIElementRef element;
} MacWindow;

static bool matches_number(CFDictionaryRef info, CFStringRef key, int64_t expected)
{
    CFNumberRef number = CFDictionaryGetValue(info, key);
    int64_t value;
    return number && CFGetTypeID(number) == CFNumberGetTypeID() &&
        CFNumberGetValue(number, kCFNumberSInt64Type, &value) && value == expected;
}

static Frame from_rect(CGRect rect)
{
    return (Frame){ rect.origin.x, rect.origin.y, rect.size.width, rect.size.height };
}

static const char *capture_frame(const Request *request, bool visible, Frame *frame)
{
    CFArrayRef windows = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, request->window_id);
    if (!windows) return "Cannot query Window Server. Use an active macOS desktop session.";
    const char *error = "The selected window ID and process no longer match. Select the window again.";
    if (CFArrayGetCount(windows) == 1) {
        CFDictionaryRef info = CFArrayGetValueAtIndex(windows, 0);
        if (matches_number(info, kCGWindowNumber, request->window_id) &&
            matches_number(info, kCGWindowOwnerPID, request->pid)) {
            CFDictionaryRef bounds = CFDictionaryGetValue(info, kCGWindowBounds);
            CGRect rect;
            if (visible && (CFDictionaryGetValue(info, kCGWindowIsOnscreen) != kCFBooleanTrue ||
                !matches_number(info, kCGWindowLayer, 0))) {
                error = "Show the selected standard window on the desktop before moving it.";
            } else if (!bounds || !CGRectMakeWithDictionaryRepresentation(bounds, &rect) ||
                !valid_frame(from_rect(rect))) {
                error = "The selected window has no usable frame. Select it again.";
            } else {
                *frame = from_rect(rect);
                error = NULL;
            }
        }
    }
    CFRelease(windows);
    return error;
}

static bool unlocked_console(void)
{
    CFDictionaryRef session = CGSessionCopyCurrentDictionary();
    if (!session) return false;
    const void *locked = CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
    const bool active = CFDictionaryGetValue(session, kCGSessionOnConsoleKey) == kCFBooleanTrue;
    CFRelease(session);
    return active && (!locked || locked == kCFBooleanFalse);
}

static bool exact_ax_window(const MacWindow *window, AXUIElementRef element)
{
    pid_t pid = 0;
    CGWindowID id = kCGNullWindowID;
    return AXUIElementGetPid(element, &pid) == kAXErrorSuccess && pid == window->request->pid &&
        window->window_number(element, &id) == kAXErrorSuccess && id == window->request->window_id;
}

static const char *find_ax_window(MacWindow *window)
{
    window->window_number = (AXWindowNumber)dlsym(RTLD_DEFAULT, "_AXUIElementGetWindow");
    if (!window->window_number) return "This macOS version cannot match Accessibility windows by exact ID.";

    AXUIElementRef application = AXUIElementCreateApplication(window->request->pid);
    if (!application) return "Cannot find the selected app. Open its window and select it again.";
    CFTypeRef value = NULL;
    const AXError error = AXUIElementCopyAttributeValue(application, kAXWindowsAttribute, &value);
    CFRelease(application);
    if (error != kAXErrorSuccess || !value || CFGetTypeID(value) != CFArrayGetTypeID()) {
        if (value) CFRelease(value);
        return "Cannot read the selected app's Accessibility windows. Make sure the app is responding.";
    }

    const CFArrayRef windows = value;
    AXUIElementRef match = NULL;
    for (CFIndex i = 0; i < CFArrayGetCount(windows); ++i) {
        AXUIElementRef element = (AXUIElementRef)CFArrayGetValueAtIndex(windows, i);
        if (CFGetTypeID(element) != AXUIElementGetTypeID() || !exact_ax_window(window, element)) continue;
        if (match) {
            CFRelease(windows);
            return "Found more than one Accessibility window for the selected ID. Select another window.";
        }
        match = element;
    }
    if (match) window->element = (AXUIElementRef)CFRetain(match);
    CFRelease(windows);
    return window->element ? NULL : "Cannot match the exact Accessibility window. Show it and select it again.";
}

static bool ax_attribute_equals(AXUIElementRef element, CFStringRef attribute, CFTypeRef expected)
{
    CFTypeRef value = NULL;
    const bool matches = AXUIElementCopyAttributeValue(element, attribute, &value) == kAXErrorSuccess &&
        value && CFEqual(value, expected);
    if (value) CFRelease(value);
    return matches;
}

static bool ax_writable(AXUIElementRef element, CFStringRef attribute)
{
    Boolean settable = false;
    return AXUIElementIsAttributeSettable(element, attribute, &settable) == kAXErrorSuccess && settable;
}

static const char *check_movable(AXUIElementRef element)
{
    if (!ax_attribute_equals(element, kAXRoleAttribute, kAXWindowRole) ||
        !ax_attribute_equals(element, kAXSubroleAttribute, kAXStandardWindowSubrole)) {
        return "The selected app does not expose a standard window. Select a normal app window.";
    }
    if (!ax_attribute_equals(element, CFSTR("AXFullScreen"), kCFBooleanFalse) ||
        !ax_attribute_equals(element, kAXMinimizedAttribute, kCFBooleanFalse)) {
        return "Cannot verify that the window is neither fullscreen nor minimized. Show it in windowed mode.";
    }
    if (!ax_writable(element, kAXPositionAttribute) || !ax_writable(element, kAXSizeAttribute)) {
        return "The selected window cannot be moved and resized. Select a resizable window.";
    }
    return NULL;
}

static const char *capture(void *context, bool visible, Frame *frame)
{
    const MacWindow *window = context;
    if (visible && !unlocked_console()) return "Unlock the active Mac desktop before moving a window.";
    return capture_frame(window->request, visible, frame);
}

static bool read_ax_value(AXUIElementRef element, CFStringRef attribute, AXValueType type, void *out)
{
    CFTypeRef value = NULL;
    const bool read = AXUIElementCopyAttributeValue(element, attribute, &value) == kAXErrorSuccess &&
        value && CFGetTypeID(value) == AXValueGetTypeID() && AXValueGetValue(value, type, out);
    if (value) CFRelease(value);
    return read;
}

static const char *read_ax(void *context, Frame *frame)
{
    const MacWindow *window = context;
    if (!exact_ax_window(window, window->element)) return "The Accessibility window changed. Select it again.";
    CGPoint position;
    CGSize size;
    if (!read_ax_value(window->element, kAXPositionAttribute, kAXValueCGPointType, &position) ||
        !read_ax_value(window->element, kAXSizeAttribute, kAXValueCGSizeType, &size)) {
        return "Cannot read the window's original Accessibility frame. Try again with the app open.";
    }
    *frame = from_rect((CGRect){ position, size });
    return valid_frame(*frame) ? NULL : "The window has an invalid Accessibility frame. Select another window.";
}

static const char *write_ax(const MacWindow *window, CFStringRef attribute, AXValueType type,
                            const void *value, WriteState *state)
{
    const bool first_move_write = state->moving && !state->attempted;
    if (state->moving && !unlocked_console()) return "Unlock the active Mac desktop before moving a window.";
    if (!exact_ax_window(window, window->element)) return "The Accessibility window changed. Select it again.";
    Frame observed;
    const char *error = capture_frame(window->request, first_move_write, &observed);
    if (error) return error;
    if (!state->attempted && !same_frame(observed, window->request->expected)) {
        return "The selected window changed size or position. Select it again.";
    }
    AXValueRef boxed = AXValueCreate(type, value);
    if (!boxed) return "Could not create a macOS window coordinate or size.";
    state->attempted = true;
    const AXError status = AXUIElementSetAttributeValue(window->element, attribute, boxed);
    CFRelease(boxed);
    if (status == kAXErrorSuccess) return NULL;
    if (status == kAXErrorAPIDisabled) return "Enable Accessibility for Cookrew in System Settings > Privacy & Security.";
    if (status == kAXErrorCannotComplete) return "The selected app did not answer Accessibility. Make sure it is responding.";
    return attribute == kAXPositionAttribute ? "The selected window refused to move." : "The selected window refused to resize.";
}

static const char *set_origin(void *context, double x, double y, WriteState *state)
{
    const CGPoint position = CGPointMake(x, y);
    return write_ax(context, kAXPositionAttribute, kAXValueCGPointType, &position, state);
}

static const char *set_size(void *context, double width, double height, WriteState *state)
{
    const CGSize size = CGSizeMake(width, height);
    return write_ax(context, kAXSizeAttribute, kAXValueCGSizeType, &size, state);
}

static void settle_pause(void *context)
{
    (void)context;
    const struct timespec delay = { .tv_nsec = 25 * 1000 * 1000 };
    nanosleep(&delay, NULL);
}

static const char *prepare(MacWindow *window)
{
    const bool moving = window->request->operation == MOVE;
    if (moving && !unlocked_console()) return "Unlock the active Mac desktop before moving a window.";
    if (!AXIsProcessTrusted()) return "Enable Accessibility for Cookrew in System Settings > Privacy & Security.";
    Frame frame;
    const char *error = capture_frame(window->request, moving, &frame);
    if (error) return error;

    AXUIElementRef system = AXUIElementCreateSystemWide();
    if (!system) return "Cannot initialize Accessibility. Try again from the active Mac session.";
    const AXError timeout = AXUIElementSetMessagingTimeout(system, 0.5f);
    CFRelease(system);
    if (timeout != kAXErrorSuccess) return "Cannot configure Accessibility messaging. Try again from the active Mac session.";
    error = find_ax_window(window);
    if (!error && moving) error = check_movable(window->element);
    return error;
}

int main(int argc, char *argv[])
{
    Request request;
    const char *error = parse_request(argc, (const char *const *)argv, &request);
    if (error) {
        fprintf(stderr, "cr-phone-window: %s\n", error);
        return 2;
    }

    MacWindow window = { .request = &request };
    error = prepare(&window);
    const WindowAccess access = { &window, capture, read_ax, set_origin, set_size, settle_pause };
    const Result result = error ? (Result){ .error = error } : relocate_window(&request, &access);
    if (window.element) CFRelease(window.element);
    if (result.error) {
        fprintf(stderr, "cr-phone-window: %s\n", result.error);
        if (result.rollback == ROLLED_BACK) fputs("The original window frame was restored.\n", stderr);
        if (result.rollback == ROLLBACK_FAILED) fputs("Could not verify rollback. Check the selected window and reposition it manually if needed.\n", stderr);
        return 1;
    }

    const Frame frame = result.frame;
    printf("{\"x\":%.17g,\"y\":%.17g,\"width\":%.17g,\"height\":%.17g}\n", frame.x, frame.y, frame.width, frame.height);
    return 0;
}
