"""Prepare an unsigned Orbit Media build for distribution without Cargo profile paths."""
import os
from pathlib import Path
import re
import struct
import sys


def portable(data, profile):
    pe = struct.unpack_from('<I', data, 60)[0]
    if data[pe:pe + 4] != b'PE\x00\x00' or data[pe + 24:pe + 26] != b'\x0b\x02':
        raise ValueError('Expected PE32+')
    # Never modify signed or checksummed files. Package before signing.
    if any(data[pe + 88:pe + 92] + data[pe + 168:pe + 176]):
        raise ValueError('Expected an unsigned compiler output')
    count = struct.unpack_from('<H', data, pe + 6)[0]
    table = pe + 24 + struct.unpack_from('<H', data, pe + 20)[0]
    result = bytearray(data)
    for section in range(table, table + count * 40, 40):
        if data[section:section + 8].rstrip(b'\0') != b'.rdata':
            continue
        size, start = struct.unpack_from('<II', data, section + 16)
        if start + size > len(data):
            raise ValueError('Invalid data section')
        # MSVC may use either long paths or 8.3 paths in C diagnostics.
        # Keep the original string width and all offsets intact.
        for encoding in ('utf-8', 'utf-16le'):
            prefix = profile.encode(encoding)
            for hit in re.finditer(re.escape(prefix), data[start:start + size], re.I):
                begin, end = start + hit.start(), start + hit.end()
                suffix = data[end:end + 40].lower()
                if not any(suffix.startswith(s.encode(encoding)) for s in ('\\.cargo\\', '\\cargo~')):
                    raise ValueError('Unexpected profile reference outside Cargo diagnostics')
                result[begin:end] = 'x'.encode(encoding) * (len(prefix) // len('x'.encode(encoding)))
    for encoding in ('utf-8', 'utf-16le'):
        if profile.lower().encode(encoding) in result.lower():
            raise ValueError('Build still contains a local profile. Check compiler remapping.')
    return result


if __name__ == '__main__':
    source, output = map(Path, sys.argv[1:])
    output.write_bytes(portable(source.read_bytes(), os.environ['USERPROFILE']))
