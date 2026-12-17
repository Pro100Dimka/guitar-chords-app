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
    canonical = json.dumps([engine, song], ensure_ascii=False, sort_keys=True).lower()
    return song, hashlib.sha256(canonical.encode()).hexdigest()


async def recording(song):
    from mutagen.mp3 import MP3

    child = await asyncio.create_subprocess_exec(
        "node", str(SCRIPT), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL)
    try:
        response, _ = await asyncio.wait_for(child.communicate(json.dumps(song).encode()), 36)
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
