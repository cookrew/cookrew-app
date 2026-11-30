#include "window-operation.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static const Frame original = { 100, 200, 900, 700 };
static const Frame phone = { -420, -12, 400, 850 };

typedef struct {
    Frame frame;
    char writes[16];
    int count;
    int fail_on;
    int lose_after;
    bool refuse_rollback_size;
    bool clamp_to_fit;
    bool oversize;
    bool stale_at_first_write;
    bool clamp_origin_until_shrunk;
    bool hidden_after_write;
    double ax_offset;
} FakeWindow;

static const char *read_frame(void *context, Frame *frame)
{
    const FakeWindow *window = context;
    if (window->lose_after && window->count >= window->lose_after) {
        return "The selected window is gone.";
    }
    *frame = window->frame;
    return NULL;
}

static const char *capture(void *context, bool visible, Frame *frame)
{
    const FakeWindow *window = context;
    if (visible && window->hidden_after_write && window->count) return "The window is no longer visible.";
    return read_frame(context, frame);
}

static const char *read_ax(void *context, Frame *frame)
{
    const FakeWindow *window = context;
    const char *error = read_frame(context, frame);
    if (!error) frame->x += window->ax_offset;
    return error;
}

static const char *record_write(FakeWindow *window, char kind)
{
    assert(window->count < (int)sizeof(window->writes) - 1);
    window->writes[window->count++] = kind;
    return window->count == window->fail_on ? "The window refused a write." : NULL;
}

static const char *guard_first_write(FakeWindow *window, WriteState *state)
{
    if (!state->attempted && window->stale_at_first_write) return "The frame changed before the first write.";
    state->attempted = true;
    return NULL;
}

static const char *set_origin(void *context, double x, double y, WriteState *state)
{
    FakeWindow *window = context;
    const char *guard = guard_first_write(window, state);
    if (guard) return guard;
    if (window->clamp_origin_until_shrunk && x == original.x && window->frame.height > original.height) x += 30;
    window->frame = (Frame){ x, y, window->frame.width, window->frame.height };
    return record_write(window, 'p');
}

static const char *set_size(void *context, double width, double height, WriteState *state)
{
    FakeWindow *window = context;
    const char *guard = guard_first_write(window, state);
    if (guard) return guard;
    const char *error = record_write(window, 's');
    if (window->refuse_rollback_size && width == original.width) return "The previous size was refused.";
    if (window->clamp_to_fit && height == phone.height) height -= 17;
    if (window->oversize && width == phone.width) width += 20;
    window->frame = (Frame){ window->frame.x, window->frame.y, width, height };
    return error;
}

static void no_pause(void *context)
{
    (void)context;
}

static Result run(FakeWindow *window, Operation operation, Frame expected, Frame destination)
{
    const Request request = { operation, 21, 42, expected, destination };
    const WindowAccess access = { window, capture, read_ax, set_origin, set_size, no_pause };
    return relocate_window(&request, &access);
}

static void test_arguments(void)
{
    const char *const args[] = {
        "cr-phone-window", "move", "21", "4294967295", "100", "200", "900", "700",
        "-420.5", "-12", "400", "850"
    };
    Request request;
    assert(parse_request(12, args, &request) == NULL);
    assert(request.operation == MOVE && request.pid == 21 && request.window_id == UINT32_MAX);
    assert(request.destination.x == -420.5);
    assert(parse_request(11, args, &request));

    const struct { int index; const char *value; } invalid[] = {
        {1, "close"}, {2, "-1"}, {2, "2147483648"}, {2, "1.0"},
        {3, "4294967296"}, {3, "0"}, {3, "1;id"},
        {4, "NaN"}, {4, "Infinity"}, {4, " 0"}, {4, "0xA"}, {4, "1e30"},
        {4, "-"}, {4, "."}, {4, "1.2.3"}, {4, "2147483648"},
        {6, "-1"}, {11, "0"}, {11, "25px"}, {11, ""}
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(invalid[0]); ++i) {
        const char *changed[12];
        memcpy(changed, args, sizeof(changed));
        changed[invalid[i].index] = invalid[i].value;
        assert(parse_request(12, changed, &request));
    }
}

static void test_move_reports_observed_frame(void)
{
    FakeWindow window = { .frame = original, .clamp_to_fit = true };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error == NULL && result.rollback == NO_ROLLBACK);
    assert(strcmp(window.writes, "sps") == 0);
    assert(result.frame.x == phone.x && result.frame.y == phone.y);
    assert(result.frame.width == phone.width && result.frame.height == phone.height - 17);
}

static void test_restore_and_stale_guard(void)
{
    FakeWindow window = { .frame = phone };
    const Frame stale = { phone.x + 2, phone.y, phone.width, phone.height };
    assert(run(&window, MOVE, stale, original).error && window.count == 0);
    assert(run(&window, RESTORE, stale, original).error && window.count == 0);
    const Result result = run(&window, RESTORE, phone, original);
    assert(result.error == NULL && strcmp(window.writes, "ps") == 0);
    assert(result.frame.x == original.x && result.frame.width == original.width);
}

static void test_move_rolls_back_even_if_a_failed_setter_mutated(void)
{
    for (int failed_write = 1; failed_write <= 3; ++failed_write) {
        FakeWindow window = { .frame = original, .fail_on = failed_write };
        const Result result = run(&window, MOVE, original, phone);
        assert(result.error && result.rollback == ROLLED_BACK);
        assert(window.frame.x == original.x && window.frame.y == original.y);
        assert(window.frame.width == original.width && window.frame.height == original.height);
    }
}

static void test_failed_verification_rolls_back(void)
{
    FakeWindow window = { .frame = original, .oversize = true };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == ROLLED_BACK);
    assert(strcmp(window.writes, "spsps") == 0);
    assert(window.frame.width == original.width && window.frame.x == original.x);
}

static void test_hidden_window_is_not_reported_as_moved(void)
{
    FakeWindow window = { .frame = original, .hidden_after_write = true };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == ROLLED_BACK);
    assert(same_frame(window.frame, original));
}

static void test_impossible_rollback_is_reported(void)
{
    FakeWindow window = { .frame = original, .fail_on = 2, .refuse_rollback_size = true };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == ROLLBACK_FAILED);
    assert(strcmp(window.writes, "spps") == 0 && window.frame.x == original.x);
}

static void test_restore_attempts_size_after_position_error(void)
{
    FakeWindow window = { .frame = phone, .fail_on = 1 };
    const Result result = run(&window, RESTORE, phone, original);
    assert(result.error == NULL && strcmp(window.writes, "ps") == 0);
}

static void test_clamped_origin_is_corrected_after_shrinking(void)
{
    FakeWindow restoring = { .frame = phone, .clamp_origin_until_shrunk = true };
    const Result restored = run(&restoring, RESTORE, phone, original);
    assert(restored.error == NULL && strcmp(restoring.writes, "psp") == 0);
    assert(restored.frame.x == original.x);

    FakeWindow rollback = { .frame = original, .fail_on = 3, .clamp_origin_until_shrunk = true };
    const Result failed = run(&rollback, MOVE, original, phone);
    assert(failed.error && failed.rollback == ROLLED_BACK);
    assert(strcmp(rollback.writes, "spspsp") == 0 && rollback.frame.x == original.x);
}

static void test_ax_and_cg_must_agree_before_moving(void)
{
    FakeWindow window = { .frame = original, .ax_offset = 20 };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == NO_ROLLBACK && window.count == 0);
}

static void test_refusal_before_first_write_is_not_rolled_back(void)
{
    FakeWindow window = { .frame = original, .stale_at_first_write = true };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == NO_ROLLBACK && window.count == 0);
}

static void test_noop_restore_returns_live_frame(void)
{
    const Frame expected = { 100.0005, 200, 900, 700 };
    FakeWindow window = { .frame = original };
    const Result result = run(&window, RESTORE, expected, expected);
    assert(result.error == NULL && result.frame.x == original.x && window.count == 0);
}

static void test_gone_window_fails_verification(void)
{
    FakeWindow window = { .frame = original, .lose_after = 1 };
    const Result result = run(&window, MOVE, original, phone);
    assert(result.error && result.rollback == ROLLBACK_FAILED);
}

int main(void)
{
    test_arguments();
    test_move_reports_observed_frame();
    test_restore_and_stale_guard();
    test_move_rolls_back_even_if_a_failed_setter_mutated();
    test_failed_verification_rolls_back();
    test_hidden_window_is_not_reported_as_moved();
    test_impossible_rollback_is_reported();
    test_restore_attempts_size_after_position_error();
    test_clamped_origin_is_corrected_after_shrinking();
    test_ax_and_cg_must_agree_before_moving();
    test_refusal_before_first_write_is_not_rolled_back();
    test_noop_restore_returns_live_frame();
    test_gone_window_fails_verification();
    puts("cr-phone-window transaction tests passed");
}
