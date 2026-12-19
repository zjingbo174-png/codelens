"""CodeLens Python trace collector.

This is a small learning debugger, not a security sandbox.  It runs the
learner's trusted code in a separate Python process and records only real
events from that run.  stdout/stderr remain the real streams; trace metadata
goes to a separate file so user prints never corrupt the protocol.
"""
import io
import json
import os
import reprlib
import sys
import traceback

MAX_STEPS = 500
MAX_OUTPUT_CHARS = 65536
MAX_VALUE_CHARS = 180

source_file, trace_file = sys.argv[1], sys.argv[2]
filename = "main.py"
with open(source_file, "r", encoding="utf-8-sig") as handle:
    source = handle.read()
source_lines = source.splitlines()

steps = []
truncated = False
current_line = None
captured_out = 0
captured_err = 0
actual_out = sys.stdout
actual_err = sys.stderr
short_repr = reprlib.Repr()
short_repr.maxstring = 100
short_repr.maxother = MAX_VALUE_CHARS
short_repr.maxlist = 12
short_repr.maxtuple = 12
short_repr.maxdict = 12
short_repr.maxset = 12
short_repr.maxlevel = 4


def safe_repr(value, limit=MAX_VALUE_CHARS):
    try:
        text = short_repr.repr(value)
    except Exception as exc:  # A broken __repr__ must not break tracing.
        text = "<无法显示 %s: %s>" % (type(value).__name__, type(exc).__name__)
    if len(text) > limit:
        return text[: limit - 1] + "…"
    return text


def snapshot(frame):
    rows = []
    for name, value in list(frame.f_locals.items()):
        if name.startswith("__"):
            continue
        rows.append({"name": str(name), "value": safe_repr(value)})
    return rows


def record_output(stream, text):
    global captured_out, captured_err
    if not isinstance(text, str):
        text = str(text)
    if not text:
        return
    if stream == "stdout":
        room = MAX_OUTPUT_CHARS - captured_out
        kept = text[: max(0, room)]
        captured_out += len(kept)
        key = "output"
    else:
        room = MAX_OUTPUT_CHARS - captured_err
        kept = text[: max(0, room)]
        captured_err += len(kept)
        key = "errorOutput"
    if kept and steps and current_line is not None:
        steps[-1][key] = steps[-1].get(key, "") + kept


class TeeStream:
    def __init__(self, raw, name):
        self._raw = raw
        self._name = name

    def write(self, text):
        record_output(self._name, text)
        self._raw.write(text)
        return len(text)

    def flush(self):
        self._raw.flush()

    def isatty(self):
        return False

    def __getattr__(self, name):
        return getattr(self._raw, name)


def stop_trace():
    global truncated
    truncated = True
    sys.settrace(None)


def append_step(frame, event, title, detail, line=None):
    global truncated
    if len(steps) >= MAX_STEPS:
        stop_trace()
        return False
    shown_line = int(frame.f_lineno if line is None else line)
    steps.append({
        "line": shown_line,
        "event": event,
        "title": title,
        "detail": detail,
        "vars": snapshot(frame),
    })
    return True


def source_text(line):
    if 1 <= line <= len(source_lines):
        text = source_lines[line - 1].strip()
        return text if len(text) <= 90 else text[:89] + "…"
    return ""


def tracer(frame, event, arg):
    global current_line
    if frame.f_code.co_filename != filename:
        return None
    if event == "call":
        name = frame.f_code.co_name
        # <module> is the program entry; comprehensions/generators are not
        # separate user-facing function calls in this panel.
        if name.startswith("<"):
            return tracer
        caller = frame.f_back
        callsite = caller.f_lineno if caller is not None and caller.f_code.co_filename == filename else None
        origin = ("从第 %s 行调用" % callsite) if callsite else "调用"
        detail = "%s %s()，进入第 %s 行函数体；变量快照是本次调用刚收到的参数。" % (
            origin, name, frame.f_code.co_firstlineno)
        append_step(frame, "call", "调用函数 %s()" % name, detail,
                    line=frame.f_code.co_firstlineno)
        return tracer
    if event == "line":
        current_line = frame.f_lineno
        if len(steps) >= MAX_STEPS:
            stop_trace()
            return None
        text = source_text(current_line)
        detail = "Python 实际执行到这一行；变量是执行该行之前的真实局部变量快照。" if not text else \
            "运行到 `%s`；变量是执行该行之前的真实局部变量快照。" % text
        append_step(frame, "line", "执行第 %d 行" % current_line, detail, line=current_line)
        return tracer
    if event == "return":
        name = frame.f_code.co_name
        if not name.startswith("<"):
            if arg is not None:
                detail = "%s() 返回；返回值：%s。变量快照保留返回前的局部变量。" % (
                    name, safe_repr(arg, 100))
                append_step(frame, "return", "从函数 %s() 返回" % name, detail)
            else:
                # Python reports arg=None both for an explicit/implicit return
                # of None and while an exception unwinds the frame.  Do not
                # claim that a failed call returned None.
                detail = "%s() 已离开当前调用；没有非 None 返回值可报告（可能是正常返回 None，也可能因异常离开）。变量快照保留离开前的局部变量。" % name
                append_step(frame, "return", "函数 %s() 结束" % name, detail)
        return tracer
    # Exceptions caught by user code are real events, but they do not become
    # separate executable lines. Uncaught exceptions are reported as failures.
    return tracer


def finish(payload):
    with open(trace_file, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False)


def user_traceback(exc):
    """Keep real traceback frames from the learner's program only."""
    tb = exc.__traceback__
    while tb is not None and tb.tb_frame.f_code.co_filename != filename:
        tb = tb.tb_next
    if tb is None:
        return "".join(traceback.format_exception_only(type(exc), exc))
    return "Traceback (most recent call last):\n" + "".join(traceback.format_tb(tb)) + \
        "".join(traceback.format_exception_only(type(exc), exc))


sys.stdout = TeeStream(actual_out, "stdout")
sys.stderr = TeeStream(actual_err, "stderr")
saved_argv = sys.argv
try:
    compiled = compile(source, filename, "exec")
except SyntaxError as exc:
    formatted = "".join(traceback.format_exception_only(type(exc), exc)).strip()
    actual_err.write(formatted + "\n")
    finish({"ok": False, "error": {"type": type(exc).__name__, "message": str(exc), "line": exc.lineno},
            "steps": []})
    sys.exit(1)
except BaseException as exc:
    formatted = user_traceback(exc)
    actual_err.write(formatted)
    finish({"ok": False, "error": {"type": type(exc).__name__, "message": str(exc)},
            "steps": []})
    sys.exit(1)

namespace = {"__name__": "__main__", "__file__": source_file, "__doc__": None}
sys.argv = [source_file]
exit_code = 0
try:
    sys.settrace(tracer)
    exec(compiled, namespace, namespace)
except SystemExit as exc:
    exit_code = exc.code if isinstance(exc.code, int) else (0 if exc.code is None else 1)
    if exit_code != 0:
        actual_err.write("SystemExit: %s\n" % exc.code)
        finish({"ok": False, "error": {"type": "SystemExit", "message": "程序以退出码 %s 结束" % exc.code},
                "steps": []})
    else:
        finish({"ok": True, "steps": steps, "truncated": truncated})
        sys.exit(0)
except BaseException as exc:
    sys.settrace(None)
    formatted = user_traceback(exc)
    actual_err.write(formatted)
    finish({"ok": False, "error": {"type": type(exc).__name__, "message": str(exc),
                                    "line": getattr(exc, "lineno", None)},
            "steps": []})
    sys.exit(1)
finally:
    sys.settrace(None)
    sys.argv = saved_argv

if exit_code != 0:
    # SystemExit was handled above; this is unreachable for other exceptions.
    sys.exit(exit_code)
finish({"ok": True, "steps": steps, "truncated": truncated})
sys.stdout = actual_out
sys.stderr = actual_err
