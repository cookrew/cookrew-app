#include "window-operation.h"

#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// Window Server frames can have fractional points. Allow round-trip noise for
// the stale-frame guard, and a point of rounding when fitting the phone screen.
static const double frame_epsilon = 0.001;
static const double fit_slack = 1.0;
static const int settle_samples = 9;

static bool digit(char ch)
{
    return ch >= '0' && ch <= '9';
}

static bool positive_integer(const char *text, unsigned long maximum, unsigned long *value)
{
    const char *end = text;
    while (digit(*end)) ++end;
    if (end == text || *end) return false;
    errno = 0;
    const unsigned long number = strtoul(text, NULL, 10);
    if (errno || !number || number > maximum) return false;
    *value = number;
    return true;
}

static bool decimal(const char *text, double *value)
{
    const char *start = text + (*text == '+' || *text == '-');
    const char *end = start;
    while (digit(*end)) ++end;
    const bool integral_digits = end != start;
    if (*end == '.') {
        start = ++end;
        while (digit(*end)) ++end;
    }
    if ((!integral_digits && end == start) || *end) return false;
    errno = 0;
    const double number = strtod(text, NULL);
    if (errno || !isfinite(number)) return false;
    *value = number;
    return true;
}

bool valid_frame(Frame frame)
{
    return fabs(frame.x) <= INT32_MAX && fabs(frame.y) <= INT32_MAX &&
        frame.width > 0 && frame.width <= INT32_MAX && frame.height > 0 && frame.height <= INT32_MAX;
}

static bool parse_frame(const char *const args[], Frame *frame)
{
    return decimal(args[0], &frame->x) && decimal(args[1], &frame->y) &&
        decimal(args[2], &frame->width) && decimal(args[3], &frame->height) && valid_frame(*frame);
}

const char *parse_request(int argc, const char *const argv[], Request *request)
{
    if (argc != 12 || (strcmp(argv[1], "move") && strcmp(argv[1], "restore"))) {
        return "Usage: cr-phone-window <move|restore> <pid> <cg-window-id> "
            "<expected-x> <expected-y> <expected-w> <expected-h> "
            "<destination-x> <destination-y> <destination-w> <destination-h>";
    }
    unsigned long pid, window_id;
    if (!positive_integer(argv[2], INT_MAX, &pid)) return "PID must be a positive decimal process ID.";
    if (!positive_integer(argv[3], UINT32_MAX, &window_id)) return "Window ID must be a positive decimal Core Graphics ID.";
    Frame expected, destination;
    if (!parse_frame(argv + 4, &expected)) return "Expected frame needs four decimal point values with positive width and height.";
    if (!parse_frame(argv + 8, &destination)) return "Destination frame needs four decimal point values with positive width and height.";
    *request = (Request){ strcmp(argv[1], "move") == 0 ? MOVE : RESTORE, (int)pid, (uint32_t)window_id, expected, destination };
    return NULL;
}

static bool same_origin(Frame a, Frame b)
{
    return fabs(a.x - b.x) <= frame_epsilon && fabs(a.y - b.y) <= frame_epsilon;
}

static bool same_size(Frame a, Frame b)
{
    return fabs(a.width - b.width) <= frame_epsilon && fabs(a.height - b.height) <= frame_epsilon;
}

bool same_frame(Frame a, Frame b)
{
    return same_origin(a, b) && same_size(a, b);
}

static bool fits(Frame frame, Frame bounds)
{
    return frame.x >= bounds.x - fit_slack && frame.y >= bounds.y - fit_slack &&
        frame.x + frame.width <= bounds.x + bounds.width + fit_slack &&
        frame.y + frame.height <= bounds.y + bounds.height + fit_slack;
}

static const char *guard_expected(const WindowAccess *access, Frame expected, Frame *observed)
{
    const char *error = access->capture(access->context, false, observed);
    if (error) return error;
    return same_frame(*observed, expected) ? NULL : "The selected window changed size or position. Select it again.";
}

static bool await_frame(const WindowAccess *access, Operation mode, Frame destination, Frame *frame)
{
    Frame previous = {0};
    for (int i = 0; i < settle_samples; ++i) {
        if (!access->capture(access->context, mode == MOVE, frame) && valid_frame(*frame) &&
            (mode == MOVE ? fits(*frame, destination) : same_frame(*frame, destination))) {
            if (same_frame(*frame, previous)) return true;
            previous = *frame;
        } else {
            previous = (Frame){0};
        }
        if (i + 1 < settle_samples) access->pause(access->context);
    }
    return false;
}

static const char *apply_move(const WindowAccess *access, Frame from, Frame to, WriteState *state)
{
    // Shrink on the original display, then place the window before expanding on
    // the new display. Apps can constrain both setters to their current screen.
    const Frame smaller = { from.x, from.y, fmin(from.width, to.width), fmin(from.height, to.height) };
    const bool shrinks = !same_size(from, smaller);
    if (shrinks) {
        const char *error = access->set_size(access->context, smaller.width, smaller.height, state);
        if (error) return error;
    }
    if (shrinks || !same_origin(from, to)) {
        const char *error = access->set_origin(access->context, to.x, to.y, state);
        if (error) return error;
    }
    return same_size(smaller, to) ? NULL : access->set_size(access->context, to.width, to.height, state);
}

static Result put_back(const WindowAccess *access, Frame original, bool after_partial_move)
{
    WriteState state = { .attempted = after_partial_move };
    const char *position_error = access->set_origin(access->context, original.x, original.y, &state);
    const char *size_error = access->set_size(access->context, original.width, original.height, &state);
    Frame observed;
    if (state.attempted && await_frame(access, RESTORE, original, &observed)) return (Result){ .frame = observed };

    // A window may be too large to reach its original origin on the other
    // display until it is resized. Correct its position once after the resize.
    if (state.attempted && !access->capture(access->context, false, &observed) &&
        same_size(observed, original) && !same_origin(observed, original)) {
        position_error = access->set_origin(access->context, original.x, original.y, &state);
        if (await_frame(access, RESTORE, original, &observed)) return (Result){ .frame = observed };
    }
    const char *error = position_error ? position_error : size_error;
    return (Result){ .error = error ? error : "The window did not return to its original frame. Reposition it manually." };
}

Result relocate_window(const Request *request, const WindowAccess *access)
{
    Frame observed;
    const char *error = guard_expected(access, request->expected, &observed);
    if (error) return (Result){ .error = error };
    if (request->operation == RESTORE) {
        if (same_frame(observed, request->destination)) return (Result){ .frame = observed };
        return put_back(access, request->destination, false);
    }

    Frame original;
    error = access->read_ax(access->context, &original);
    if (!error) error = guard_expected(access, request->expected, &observed);
    if (error) return (Result){ .error = error };
    // The caller retains the original Core Graphics frame for session-end
    // restoration. Refuse windows whose AX frame cannot round-trip it.
    if (!same_frame(original, observed)) {
        return (Result){ .error = "Accessibility and Window Server disagree about the original frame. Select another window." };
    }

    WriteState state = { .moving = true };
    error = apply_move(access, original, request->destination, &state);
    if (!error && await_frame(access, MOVE, request->destination, &observed)) return (Result){ .frame = observed };
    if (!error) error = "The window did not fit on the phone display. Try a smaller or resizable window.";
    if (!state.attempted) return (Result){ .error = error };

    const Result rollback = put_back(access, original, true);
    return (Result){ .error = error, .rollback = rollback.error ? ROLLBACK_FAILED : ROLLED_BACK };
}
