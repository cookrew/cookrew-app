#ifndef CR_PHONE_WINDOW_OPERATION_H
#define CR_PHONE_WINDOW_OPERATION_H

#include <stdbool.h>
#include <stdint.h>

typedef struct { double x, y, width, height; } Frame;
typedef enum { MOVE, RESTORE } Operation;
typedef struct {
    Operation operation;
    int pid;
    uint32_t window_id;
    Frame expected;
    Frame destination;
} Request;

typedef struct {
    bool moving;
    // Set only when the platform setter is called, even if it returns an error.
    bool attempted;
} WriteState;

typedef struct {
    void *context;
    const char *(*capture)(void *context, bool visible, Frame *frame);
    const char *(*read_ax)(void *context, Frame *frame);
    const char *(*set_origin)(void *context, double x, double y, WriteState *state);
    const char *(*set_size)(void *context, double width, double height, WriteState *state);
    void (*pause)(void *context);
} WindowAccess;

typedef enum { NO_ROLLBACK, ROLLED_BACK, ROLLBACK_FAILED } Rollback;
typedef struct {
    const char *error;
    Rollback rollback;
    Frame frame;
} Result;

bool valid_frame(Frame frame);
bool same_frame(Frame a, Frame b);
const char *parse_request(int argc, const char *const argv[], Request *request);
Result relocate_window(const Request *request, const WindowAccess *access);

#endif
