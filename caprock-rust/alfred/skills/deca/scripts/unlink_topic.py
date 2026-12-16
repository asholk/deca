"""Verify or remove the current DECA route for a specific Telegram topic."""

import argparse
import json
import urllib.error
from uuid import UUID

from materials import Daemon, topic_address


NEXUS = "/v1/telegram/nexus"


def current_topic(daemon, address):
    chat, thread = address
    matches = [
        topic for topic in daemon.call(NEXUS)["topics"]
        if int(topic["chat"]) == chat and int(topic["thread"]) == thread
    ]
    if len(matches) > 1:
        raise ValueError("the topic binding is ambiguous")
    return matches[0] if matches else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--topic", required=True, help="exact https://t.me/c/GROUP/THREAD link")
    parser.add_argument("--session", type=UUID, help="unlink only if this is still the linked session")
    args = parser.parse_args()
    try:
        daemon = Daemon()
        address = topic_address(args.topic)
        topic = current_topic(daemon, address)
        if not topic:
            print(json.dumps({"linked": False}))
            return
        session = str(UUID(topic["session"]))
        if args.session is None:
            print(json.dumps({"linked": True, "name": topic["name"], "session": session}, ensure_ascii=False))
            return
        if str(args.session) != session:
            raise ValueError("this topic is now linked to a different session")
        request = {"chat": str(address[0]), "thread": address[1], "session": session}
        if topic.get("binding"):
            request["binding"] = topic["binding"]
        if not daemon.call(NEXUS + "/unlink", body=request).get("unlinked"):
            raise ValueError("DECA did not confirm the unlink")
        if current_topic(daemon, address) is not None:
            raise ValueError("the topic is linked again")
        print(json.dumps({"unlinked": True, "name": topic["name"], "session": session}, ensure_ascii=False))
    except urllib.error.HTTPError as error:
        parser.exit(1, f"DECA rejected the request (HTTP {error.code}).\n")
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"Could not verify the operation: {error}\n")


if __name__ == "__main__":
    main()
