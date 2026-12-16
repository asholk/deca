"""Launch the same standalone DECA tools from Codex and Claude Code."""

import json
import os
from pathlib import Path
import subprocess
import sys
from uuid import UUID


def daemon_binary() -> Path:
    name = "deca-daemon.exe" if os.name == "nt" else "deca-daemon"
    if explicit := os.environ.get("DECA_DAEMON_BIN"):
        candidates = [Path(explicit)]
    else:
        if os.name == "nt":
            config = Path(os.environ["APPDATA"])
        elif sys.platform == "darwin":
            config = Path.home() / "Library" / "Application Support"
        else:
            config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
        installed = config / "deca" / "bin" / name
        candidates = [installed]
        pointer = Path(__file__).with_name(".deca-daemon-path")
        if pointer.is_file():
            candidates.append(Path(pointer.read_text(encoding="utf-8-sig").strip()))
    for path in candidates:
        if path.is_absolute() and path.name == name and path.is_file():
            return path
    raise OSError("The standalone deca-daemon executable is unavailable.")


def emit_hook(payload):
    workspace = Path(__file__).resolve().parent
    output = payload["hookSpecificOutput"]
    if Path.cwd().resolve() == workspace:
        try:
            skill_file = workspace / "skills" / "alfred-butler" / "SKILL.md"
            skill = skill_file.read_text(encoding="utf-8-sig").split("\n---\n", 1)[1].strip()
        except (OSError, UnicodeError, IndexError):
            skill = ""
        if skill:
            output["additionalContext"] = skill + "\n\n" + output["additionalContext"]
    print(json.dumps(payload))


def configure_profile():
    if os.environ.get("DECA_DATA_DIR") or os.environ.get("DECA_OBSERVE_PROFILE"):
        return
    observation = Path(__file__).with_name(".deca-observe-profile")
    if not observation.is_file():
        return
    profile = Path(observation.read_text(encoding="utf-8-sig").strip())
    if not profile.is_absolute():
        return
    try:
        runtime = json.loads((profile / "runtime.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        runtime = {}
    # The migration reused the data directory. Only a DECA-owned runtime
    # may promote that explicitly pinned directory to an operational profile.
    key = "DECA_DATA_DIR" if runtime.get("product") == "DECA" else "DECA_OBSERVE_PROFILE"
    os.environ[key] = str(profile)


def send_file(session, path):
    from urllib.error import HTTPError

    sys.path.insert(0, str(Path(__file__).resolve().parent / "skills" / "deca" / "scripts"))
    from materials import Daemon

    profile = os.environ.get("DECA_DATA_DIR")
    if not profile:
        raise ValueError("a live DECA profile is required")
    runtime = json.loads((Path(profile) / "runtime.json").read_text(encoding="utf-8-sig"))
    if runtime.get("product") != "DECA":
        raise ValueError("the selected runtime is not DECA")
    sid = UUID(session)
    try:
        reply = Daemon().call(f"/v1/sessions/{sid}/artifact/telegram", body={"path": path})
    except HTTPError as exc:
        print(exc.read().decode("utf-8", "replace"), file=sys.stderr)
        return 1
    print(json.dumps(reply))
    return 0 if reply.get("sent") is True else 1


def main() -> int:
    if len(sys.argv) < 2:
        return 2
    mode, *args = sys.argv[1:]
    if mode == "send-file" and len(args) == 2:
        try:
            configure_profile()
            return send_file(*args)
        except (OSError, KeyError, ValueError) as error:
            print(f"DECA could not confirm the file delivery: {error}", file=sys.stderr)
            return 1
    if mode not in {"mcp", "hook", "context"} or (args and mode != "context"):
        return 2
    try:
        configure_profile()
        if mode == "hook" and not sys.stdin.isatty():
            # Drain the clients' JSON without retaining or parsing the prompt.
            while sys.stdin.buffer.read(65536):
                pass
        command = [str(daemon_binary()), "prompt-context" if mode == "hook" else mode, *args]
        if mode == "hook":
            completed = subprocess.run(
                command, stdin=subprocess.DEVNULL, capture_output=True, timeout=6, check=True
            )
            emit_hook(json.loads(completed.stdout))
            return 0
        return subprocess.call(command)
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        if mode != "hook":
            print("The standalone DECA executable could not be run.", file=sys.stderr)
            return 1
        state = {"errors": {"daemon": "The standalone DECA hook could not obtain a snapshot."}}
        emit_hook({"hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": "DECA runtime state.\n" + json.dumps(state),
        }})
        return 0


if __name__ == "__main__":
    sys.exit(main())
