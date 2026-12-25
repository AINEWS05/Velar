"""Run a command on a fresh pseudo-terminal, answer its prompt, report the outcome.

Used by tests/hook-tty-prompt.test.ts (and for manual reproduction).

  python3 pty-run.py <stdin-file> <key-hex> <wait-for> <cmd> [args...]

The child gets the pty as its controlling terminal (so it can open /dev/tty)
and <stdin-file> as its stdin, the way Claude Code starts a hook with the
JSON payload on stdin. Once <wait-for> appears on the terminal (or after 10s),
the bytes of <key-hex> are typed. Prints one JSON line:
  {"exit": int|null, "signal": int|null, "sawPrompt": bool, "output": str}
"""
import json
import os
import pty
import select
import signal
import sys
import time


def main() -> None:
    stdin_file, key_hex, wait_for, *cmd = sys.argv[1:]
    key = bytes.fromhex(key_hex)
    pid, fd = pty.fork()
    if pid == 0:
        f = os.open(stdin_file, os.O_RDONLY)
        os.dup2(f, 0)
        os.close(f)
        os.execvp(cmd[0], cmd)

    out = b""
    sent = False
    saw_prompt = False
    start = time.time()
    deadline = start + 30
    while time.time() < deadline:
        if not sent and (wait_for.encode() in out or time.time() - start > 10):
            saw_prompt = wait_for.encode() in out
            time.sleep(0.3)
            os.write(fd, key)
            sent = True
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            out += chunk
        else:
            done, _ = os.waitpid(pid, os.WNOHANG)
            if done:
                break
    else:
        os.kill(pid, signal.SIGKILL)

    _, status = os.waitpid(pid, 0)
    print(json.dumps({
        "exit": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
        "signal": os.WTERMSIG(status) if os.WIFSIGNALED(status) else None,
        "sawPrompt": saw_prompt,
        "output": out.decode("utf-8", "replace"),
    }))


if __name__ == "__main__":
    main()
