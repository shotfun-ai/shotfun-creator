#!/usr/bin/env python3
import argparse
import json
import pathlib


def seconds_to_srt_ts(value: float) -> str:
    total_ms = int(round(float(value) * 1000))
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    seconds, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{ms:03d}"


def build_srt(segments: list[dict]) -> str:
    blocks = []
    for index, seg in enumerate(segments, start=1):
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        blocks.append(
            "\n".join(
                [
                    str(index),
                    f'{seconds_to_srt_ts(seg.get("start", 0))} --> {seconds_to_srt_ts(seg.get("end", 0))}',
                    text,
                ]
            )
        )
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("json_files", nargs="+")
    args = parser.parse_args()

    for raw_path in args.json_files:
        path = pathlib.Path(raw_path)
        segments = json.loads(path.read_text())
        output_path = path.with_suffix(".srt")
        output_path.write_text(build_srt(segments))
        print(output_path)


if __name__ == "__main__":
    main()
