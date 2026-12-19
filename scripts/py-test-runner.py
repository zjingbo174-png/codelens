"""CodeLens local Python test runner (Day 8).

Runs only explicit local cases supplied by the main process. Each case gets a
fresh namespace with the same source. Line coverage comes from sys.settrace,
never from static guesses. Results are written as JSON; stdout/stderr printed
by user code are captured and kept away from the result channel.
"""
import contextlib
import dis
import io
import json
import sys
import types

USER_FILENAME = '<codelens-local-tests>'


def collected_lines(code_obj, target):
    for _offset, line in dis.findlinestarts(code_obj):
        if line and line > 0:
            target.add(line)
    for const in code_obj.co_consts:
        if isinstance(const, types.CodeType):
            collected_lines(const, target)


def actual_text(value):
    try:
        text = repr(value)
    except Exception:
        text = '<无法显示返回值>'
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    return text if len(text) <= 240 else text[:239] + '…'


def write_result(path, value):
    with open(path, 'w', encoding='utf-8') as handle:
        json.dump(value, handle, ensure_ascii=False)


def main():
    if len(sys.argv) != 3:
        return 2
    config_path, result_path = sys.argv[1], sys.argv[2]
    try:
        with open(config_path, 'r', encoding='utf-8-sig') as handle:
            config = json.load(handle)
        code = config['code']
        cases = config['tests']
        if not isinstance(code, str) or not isinstance(cases, list) or not cases:
            raise ValueError('invalid config')
    except Exception:
        write_result(result_path, {'ok': False, 'code': 'TEST_RUN_FAILED', 'message': '本地测试配置无法读取。'})
        return 2
    try:
        code_obj = compile(code, USER_FILENAME, 'exec')
    except SyntaxError as exc:
        where = f'第 {exc.lineno} 行' if exc.lineno else '代码'
        detail = (exc.msg or '语法错误').strip()
        write_result(result_path, {'ok': False, 'code': 'SYNTAX_ERROR', 'message': f'{where}有语法错误：{detail}。测试没有执行。'})
        return 2
    except Exception as exc:
        write_result(result_path, {'ok': False, 'code': 'SYNTAX_ERROR', 'message': f'无法编译代码：{type(exc).__name__}: {str(exc)[:300]}。测试没有执行。'})
        return 2

    executable = set()
    collected_lines(code_obj, executable)
    covered = set()
    results = []
    monitoring = getattr(sys, 'monitoring', None)
    monitoring_tool = None
    if monitoring is not None and hasattr(monitoring, 'events') and hasattr(monitoring.events, 'LINE'):
        # Python 3.12+ can emit source-level line events without the synthetic
        # cleanup instruction that a trace hook attributes to a `break` line.
        # That distinction matters here: a loop that merely finished must not
        # claim that its break branch was covered.
        for candidate in range(6):
            if monitoring.get_tool(candidate) is not None:
                continue
            try:
                monitoring.use_tool_id(candidate, 'codelens-local-tests')
                monitoring_tool = candidate
                break
            except Exception:
                monitoring_tool = None

    if monitoring_tool is not None:
        def line_event(code, line):
            if code.co_filename == USER_FILENAME:
                covered.add(line)

        monitoring.register_callback(monitoring_tool, monitoring.events.LINE, line_event)
        monitoring.set_events(monitoring_tool, monitoring.events.LINE)

    def tracer(frame, event, arg):
        if frame.f_code.co_filename != USER_FILENAME:
            return None
        if event == 'line':
            covered.add(frame.f_lineno)
        return tracer

    for index, case in enumerate(cases):
        name = str(case.get('name', f'用例 {index + 1}'))
        expression = str(case.get('expression', ''))
        expected = case.get('expected')
        entry = {'name': name, 'expression': expression, 'expected': expected, 'passed': False}
        try:
            expr_obj = compile(expression, '<codelens-test-expression>', 'eval')
        except SyntaxError as exc:
            detail = (exc.msg or '语法错误').strip()
            entry['error'] = f'测试表达式有语法错误：{detail}'
            results.append(entry)
            continue
        namespace = {'__name__': 'codelens_local_tests', '__file__': USER_FILENAME}
        out_buffer = io.StringIO()
        err_buffer = io.StringIO()
        previous_trace = sys.gettrace()
        try:
            if monitoring_tool is None:
                sys.settrace(tracer)
            with contextlib.redirect_stdout(out_buffer), contextlib.redirect_stderr(err_buffer):
                exec(code_obj, namespace)
                value = eval(expr_obj, namespace)
        except BaseException as exc:
            # A failing case must not stop the suite. SystemExit/KeyboardInterrupt
            # from user code are reported as this case's error, not as a runner crash.
            entry['error'] = f'{type(exc).__name__}: {str(exc)[:300]}'
        else:
            try:
                normalized = json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))
            except Exception:
                normalized = value
            try:
                passed = bool(normalized == expected)
            except Exception:
                passed = False
            entry['passed'] = passed
            entry['actualText'] = actual_text(value)
        finally:
            if monitoring_tool is None:
                sys.settrace(previous_trace)
        results.append(entry)

    if monitoring_tool is not None:
        try:
            monitoring.set_events(monitoring_tool, 0)
            monitoring.register_callback(monitoring_tool, monitoring.events.LINE, None)
            monitoring.free_tool_id(monitoring_tool)
        except Exception:
            pass

    passed_count = sum(1 for entry in results if entry.get('passed') is True)
    all_passed = passed_count == len(results)
    write_result(result_path, {
        'ok': True,
        'results': results,
        'coveredLines': sorted(covered),
        'executableLines': sorted(executable),
    })
    return 0 if all_passed else 1


if __name__ == '__main__':
    sys.exit(main())
