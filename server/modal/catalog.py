"""Catalog requests accept an identity, never a client URL or audio payload."""
import asyncio
import hashlib
import io
import json
import math
import unicodedata
from pathlib import Path

from fastapi import HTTPException

SCRIPT = Path(__file__).with_name("catalog.cjs")


def identity(payload, engine):
    if not isinstance(payload, dict) or set(payload) - {"artist", "title", "album", "duration"}:
        raise HTTPException(400)
    song = {}
    for field in ("artist", "title", "album"):
        text = payload.get(field, "")
        if not isinstance(text, str) or len(text) > 180:
            raise HTTPException(400)
        text = " ".join(unicodedata.normalize("NFC", text).split())
        if not text and field == "album":
            continue
        if not any(c.isalnum() for c in text) or any(unicodedata.category(c) in ("Cc", "Cs") for c in text):
            raise HTTPException(400)
        song[field] = text
    if song["artist"].lower() == "люмен":
        song["artist"] = "Lumen"
    if "duration" in payload:
        seconds = payload["duration"]
        if type(seconds) not in (int, float) or not 20 <= seconds <= 900:
            raise HTTPException(400)
        song["duration"] = round(seconds, 3)
    canonical = json.dumps([engine, "lyrics-v1", song], ensure_ascii=False, sort_keys=True).lower()
    return song, hashlib.sha256(canonical.encode()).hexdigest()


async def recording(song):
    from mutagen.mp3 import MP3

    child = await asyncio.create_subprocess_exec(
        "node", str(SCRIPT), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL)
    try:
        response, _ = await asyncio.wait_for(child.communicate(json.dumps(song).encode()), 39)
        if child.returncode:
            raise HTTPException(404)
        info, audio = response.split(b"\n", 1)
        meta = json.loads(info)
        duration = MP3(io.BytesIO(audio)).info.length
        if not math.isfinite(duration) or abs(duration - meta["duration"]) > 2:
            raise HTTPException(422)
        return meta, audio
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(422)
    finally:
        if child.returncode is None:
            child.kill()
            await child.wait()


def lyric_words(lyrics, score):
    """Use LRC line times, or distribute plain words over the detected vocal attacks."""
    rows = lyrics["lines"]
    duration = score["duration"]
    count = sum(len(row["text"].split()) for row in rows)
    if not 2 <= count <= 9000:
        return []
    starts = []
    if "start" not in rows[0]:
        track = next((t for t in score["stemScore"].get("tracks", [])
                      if t.get("trackName") == "Вокал"), None)
        if track:
            beats = [t for bar in track["grid"] for t in bar["beats"][:-1]]
            beats.append(track["grid"][-1]["beats"][-1])
            for note in track["notes"]:
                pos = note["tick"] * track["beatUnit"] / 96
                i = int(pos)
                if 0 <= pos < len(beats) - 1:
                    starts.append(beats[i] + (pos-i) * (beats[i+1]-beats[i]))
        starts = sorted(set(t for t in starts if 0 <= t < duration)) or [0]
        starts.append(duration)

    def estimate(index):
        pos = index * (len(starts)-1) / count
        i = min(int(pos), len(starts)-2)
        return starts[i] + (pos-i) * (starts[i+1]-starts[i])

    result = []
    for index, row in enumerate(rows):
        tokens = row["text"].split()
        if not starts:
            start = row["start"]
            end = min(duration, rows[index+1]["start"] if index+1 < len(rows) else duration)
            if not 0 <= start < end:
                return []
            step = min(end-start, max(2, len(tokens)*0.75)) / len(tokens)
        for j, word in enumerate(tokens):
            if len(word) > 200:
                return []
            a = estimate(len(result)) if starts else start + j * step
            b = estimate(len(result)+1) if starts else a + step
            result.append(dict(word=word, start=a, end=min(b, a+1.5, duration),
                               timingEstimated=True, lineStart=j == 0))
    return result
