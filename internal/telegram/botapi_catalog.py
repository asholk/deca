"""Extract the Bot API catalog from a saved core.telegram.org/bots/api HTML page.

Run with the reference file and --write to update the snapshot. Without
--write, exit nonzero if the page disagrees with the checked-in catalog.
"""

import argparse
import html
import json
from pathlib import Path
import re


def plain(markup):
    return html.unescape(re.sub(r"<[^>]+>", "", markup)).strip()


def rows(markup):
    table = re.search(r"<table\b[^>]*>(.*?)</table>", markup, re.S)
    if table is None:
        return []
    return [re.findall(r"<td>(.*?)</td>", row, re.S)
            for row in re.findall(r"<tr>(.*?)</tr>", table[1], re.S)
            if "<td>" in row]


def links(markup):
    return re.findall(r'href="#([^"]+)"', markup)


def extract(page):
    version = re.search(r"<strong>Bot API (\d+\.\d+)</strong>", page)[1]
    sections = re.split(r'<h4><a[^>]* name="([^"]+)"[^>]*>.*?</a>(.*?)</h4>', page, flags=re.S)
    headings = {anchor: (plain(title), re.split(r"<h[1-3]\b", section)[0])
                for anchor, title, section in zip(sections[1::3], sections[2::3], sections[3::3])}

    def uploads(anchor, trail):
        if anchor == "inputfile":
            return True
        if anchor in trail or anchor not in headings:
            return False
        section = headings[anchor][1]
        fields = rows(section)
        if fields:
            return any("attach://" in plain(row[-1]) or any(uploads(ref, trail | {anchor}) for ref in links(row[1]))
                       for row in fields)
        alternatives = re.findall(r'<li><a href="#([^"]+)"', section)
        return any(uploads(ref, trail | {anchor}) for ref in alternatives)

    methods = {}
    for anchor, (name, section) in headings.items():
        if not re.fullmatch(r"[a-z][A-Za-z0-9]+", name):
            continue
        if anchor != name.lower():
            raise ValueError(f"unexpected anchor for method {name}: {anchor}")
        fields = {}
        for field, kind, required, description in rows(section):
            # The rich draft expressly forbids direct uploads. Other methods
            # can forbid them conditionally, such as inline message edits.
            if "direct upload of new files" in plain(description).lower() and name == "sendRichMessageDraft":
                continue
            if any(uploads(ref, {anchor}) for ref in links(kind)) or "attach://" in plain(description):
                needs_file = plain(kind) in {"InputFile", "InputProfilePhoto", "InputStoryContent"}
                fields[plain(field)] = "required" if needs_file and plain(required) == "Yes" else "optional"
        methods[name] = {"upload_fields": fields} if fields else {}

    updates = {plain(row[0]): plain(row[1]) for row in rows(headings["update"][1])}
    if updates.pop("update_id") != "Integer" or not methods or not updates:
        raise ValueError("could not find official methods and updates")
    return {"version": version, "methods": methods, "updates": updates}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    catalog = Path(__file__).with_name("botapi_catalog.json")
    data = extract(args.reference.read_text(encoding="utf-8"))
    rendered = json.dumps(data, indent=2, sort_keys=True) + "\n"
    if args.write:
        catalog.write_bytes(rendered.encode("utf-8"))
    elif catalog.read_text(encoding="utf-8") != rendered:
        raise SystemExit("The official Bot API reference differs from botapi_catalog.json")
    print(f"Bot API {data['version']}: {len(data['methods'])} methods, {len(data['updates'])} updates")


if __name__ == "__main__":
    main()
