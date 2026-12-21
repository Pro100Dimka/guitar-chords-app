"""Concurrent transfers with serialized admission to the GPU."""
import asyncio
import base64
import binascii
import gzip
import hashlib
import json
import re
import secrets
import time
from datetime import date, datetime, timezone

import modal
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import Response, JSONResponse
from starlette.requests import ClientDisconnect
from catalog import identity, recording, lyric_words, upload_metadata, upload_lyrics

MAX_BYTES = 128 * 1024 * 1024
TOTAL = 30
PER_INSTALL = 6
RATE_CHANGE = date(2026, 12, 21)
GPU_TIMEOUT = 120
STARTUP_ALLOWANCE = 12
GPU_MONTH_SECONDS = 32000
JOB_SECONDS = 1800
BUSY_SECONDS = 180
PART = 512 * 1024


def today():
    return datetime.now(timezone.utc).date()


async def first_free(store, prefix, limit):
    # Atomic claims always fill a contiguous prefix, even across deployments.
    low, high = 0, limit
    while low < high:
        mid = (low + high) // 2
        if await store.contains.aio((*prefix, mid)):
            low = mid + 1
        else:
            high = mid
    return low


async def gpu_budget(store, month):
    """The single admission lock serializes claims. Settle only the preceding worker."""
    key = (month, "gpu-seconds")
    seconds, last = await store.get.aio(key) or (0, None)
    if last:
        elapsed = await store.get.aio(("elapsed", last))
        if isinstance(elapsed, int) and 0 < elapsed < GPU_TIMEOUT:
            seconds -= GPU_TIMEOUT - elapsed
    # Keep the full reservation for cancellations, timeouts and missing reports.
    projected = seconds + GPU_TIMEOUT + STARTUP_ALLOWANCE
    if projected > GPU_MONTH_SECONDS:
        raise HTTPException(429)
    return key, projected


def allowance(first, now, daily, previous):
    # Do not retroactively award or remove attempts when rates change mid-cycle.
    days = now.day - first + 1
    old = max(0, RATE_CHANGE.day - first) if now.replace(day=1) == RATE_CHANGE.replace(day=1) else 0
    old = min(days, old)
    return old * previous + (days - old) * daily


async def quota(store, device, reserve=False, register=False, reservation=None):
    if await store.get.aio("testing_without_daily_limits") is True:
        return
    now = today()
    day = now.isoformat()
    # Modal Starter billing cycles are UTC calendar months.
    month = day[:7]
    budget_key, projected = await gpu_budget(store, month)
    account = hashlib.sha256((month + device).encode()).hexdigest()
    # Register on first use. Only a month-scoped hash identifies the installation.
    start_key = (month, "first", account)
    # Preserve existing daily claims on migration. Later cycles start
    # with the billing period and extend the same slot ranges each day.
    migration = await store.get.aio((month, "start"))
    start = migration or 1
    origin = now.replace(day=start).isoformat()
    shared = (origin,)
    personal = (origin, hashlib.sha256((origin + device).encode()).hexdigest())
    first = await store.get.aio(start_key)
    if first is None:
        first = start if migration and await store.contains.aio((*personal, 0)) else now.day
        if reserve or register:
            if not await store.put.aio(start_key, first, skip_if_exists=True):
                first = await store.get.aio(start_key)
    groups = [(shared, allowance(start, now, TOTAL, 15)),
              (personal, allowance(first, now, PER_INSTALL, 3))]
    for prefix, limit in groups:
        if await store.contains.aio((*prefix, limit - 1)):
            raise HTTPException(429)
    if reserve:
        for prefix, limit in reversed(groups):
            index = await first_free(store, prefix, limit)
            for i in range(index, limit):
                if await store.put.aio((*prefix, i), True, skip_if_exists=True):
                    break
            else:
                raise HTTPException(429)
        await store.put.aio(budget_key, (projected, reservation))


async def retain_month(store):
    # Modal Dict entries expire after seven inactive days. Refresh only
    # current-month counters, never cached scores, jobs or old months.
    month = today().isoformat()[:7]
    keys = [key async for key in store.keys.aio()
            if isinstance(key, tuple) and key and isinstance(key[0], str)
            and key[0].startswith(month)]
    for i in range(0, len(keys), 16):
        await asyncio.gather(*(store.get.aio(key) for key in keys[i:i + 16]))


def create_api(worker, store, engine="test"):
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    admission = asyncio.Lock()
    searching = asyncio.Lock()

    async def cached(digest):
        hit = await store.get.aio(("score-v1", digest))
        if hit and hit[0] > time.time():
            return hit[1]

    def score_response(request, data, cache_status=None):
        headers = {"Cache-Control": "no-store"}
        # A legacy client rejects the entire score on seeing four strings.
        # Filter only the response so cache hits and job replays retain bass.
        if request.headers.get("x-bass-tab") != "1":
            score = json.loads(gzip.decompress(data))
            tab = score.get("stemScore") or {}
            tracks = tab.get("tracks") or []
            if any(t.get("instrument") == "bass" for t in tracks):
                tab["tracks"] = [t for t in tracks if t.get("instrument") != "bass"]
                data = gzip.compress(json.dumps(score, separators=(",", ":")).encode(), compresslevel=1)
        if cache_status:
            headers["X-Score-Cache"] = cache_status
        for item in request.headers.get("accept-encoding", "").split(","):
            match = re.fullmatch(r"gzip(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?", item.strip(), re.I)
            if match and float(match.group(1) or "1") > 0:
                headers["Content-Encoding"] = "gzip"
                break
        else:
            data = gzip.decompress(data)
        return Response(data, media_type="application/json", headers=headers)

    @api.post("/v1/catalog")
    async def catalog(request: Request):
        device = request.headers.get("x-install", "")
        if not re.fullmatch("[a-f0-9]{32}", device):
            raise HTTPException(400)
        length = request.headers.get("content-length", "")
        if not length.isdigit() or not 1 <= int(length) <= 4096:
            raise HTTPException(413)
        try:
            song, digest = identity(await request.json(), engine)
        except ValueError:
            raise HTTPException(400)
        hit = await cached(digest)
        if hit:
            return score_response(request, hit, "hit")
        if request.headers.get("cache-control") == "only-if-cached":
            raise HTTPException(504)
        if searching.locked():
            raise HTTPException(503)
        # No network searches under the lock used for cancellation and polling.
        async with searching:
            await available(device)
            meta, audio = await recording(song)
            # Shazam can add an album or a more precise duration later. Only
            # share across distinct identities if the actual MP3 is identical.
            audio_key = ("audio-v1", engine, hashlib.sha256(audio).digest())
            previous = await store.get.aio(audio_key)
            if previous:
                hit = await cached(previous)
                if hit:
                    score = json.loads(gzip.decompress(hit))
                    if abs(score["duration"] - meta["duration"]) <= 2:
                        return await publish(request, digest, meta, audio_key, score, "audio-hit")
            async with admission:
                await available(device)
                return await submit(request, device, audio, (digest, meta, audio_key))

    async def publish(request, digest, meta, audio_key, score, status):
        if not score.get("stemScore") or abs(score["duration"] - meta["duration"]) > 2:
            raise HTTPException(422)
        score["contentSource"] = meta["contentSource"]
        # A matching audio digest can be cached under another edition's title.
        score.pop("lyricWords", None)
        score.pop("lyricsSource", None)
        if meta.get("catalogLyrics"):
            try:
                words = lyric_words(meta["catalogLyrics"], score)
                if words:
                    score["lyricWords"] = words
                    score["lyricsSource"] = meta["catalogLyrics"]["source"]
            except (ValueError, TypeError, IndexError, KeyError, ArithmeticError):
                pass  # A malformed optional reference must never discard the tabs.
        data = gzip.compress(json.dumps(score, separators=(",", ":")).encode(), compresslevel=1)
        if len(data) < 1_000_000:
            try:
                await store.put.aio(("score-v1", digest), (time.time() + 7 * 86400, data))
                await store.put.aio(audio_key, digest)
            except Exception:
                pass  # A cache outage must not discard a finished score.
        return score_response(request, data, status)

    async def available(device, register=False):
        busy = await store.get.aio("busy")
        if busy and busy[1] > time.time():
            # A suspended client may never poll a completed job. Its result
            # stays private and retrievable until acknowledgement or expiry.
            try:
                await modal.FunctionCall.from_id(busy[0]).get.aio(timeout=0)
            except Exception:
                raise HTTPException(503)
        await quota(store, device, register=register)
    # One CPU container. Keep partial data only in RAM, never in the quota store.
    uploads = {}

    def remove(key):
        item = uploads.pop(key, None)
        if item:
            item["expiry"].cancel()
        return item

    def refresh(key):
        item = uploads[key]
        if "expiry" in item:
            item["expiry"].cancel()
        item["expiry"] = asyncio.get_running_loop().call_later(120, remove, key)

    @api.api_route("/v1/part", methods=["GET", "PUT", "DELETE"])
    async def part(request: Request):
        key = request.headers.get("x-upload")
        item = uploads.get(key)
        if not item:
            raise HTTPException(410)
        if request.method == "DELETE":
            remove(key)
            return Response(status_code=204)
        index = request.headers.get("x-index", "")
        if not re.fullmatch("[0-9]{1,3}", index):
            raise HTTPException(400)
        index = int(index)
        if request.method == "GET":
            return Response(status_code=204 if index in item["parts"] else 404,
                            headers={"Cache-Control": "no-store"})
        length = min(PART, item["size"] - index * PART)
        encoded = request.headers.get("x-part-encoding") == "base64"
        wire_size = 4 * ((length + 2) // 3) if encoded else length
        if length <= 0 or request.headers.get("content-length") != str(wire_size):
            raise HTTPException(413)
        try:
            data = await request.body()
            if encoded:
                data = base64.b64decode(data, validate=True)
        except (ClientDisconnect, binascii.Error):
            raise HTTPException(400)
        if len(data) != length or uploads.get(key) is not item:
            raise HTTPException(409)
        item["parts"][index] = data
        refresh(key)
        return Response(status_code=204)

    @api.api_route("/v1", methods=["POST", "GET", "DELETE"])
    async def analyze(request: Request):
        # Wait outside the lock so cancellation and other clients remain responsive.
        pending = None
        token = request.headers.get("x-job", "")
        if (request.method == "GET" and request.headers.get("x-wait") == "20"
                and re.fullmatch("[a-f0-9]{64}", token)):
            entry = await store.get.aio(("job", hashlib.sha256(token.encode()).digest()))
            if entry and len(entry) == 2 and entry[1] > time.time():
                try:
                    if request.headers.get("x-progress") == "1":
                        progress = modal.Queue.from_name("freetune-progress-v1", create_if_missing=True)
                        amount = await progress.get.aio(
                            partition=hashlib.sha256(token.encode()).hexdigest(), timeout=20)
                        if isinstance(amount, int) and 0 < amount < 100:
                            pending = Response(status_code=202, headers={
                                "X-Progress": str(amount), "Cache-Control": "no-store"})
                        elif amount == 100:
                            await modal.FunctionCall.from_id(entry[0]).get.aio(timeout=3)
                    else:
                        await modal.FunctionCall.from_id(entry[0]).get.aio(timeout=20)
                except TimeoutError:
                    pending = Response(status_code=202, headers={"Cache-Control": "no-store"})
                except Exception:
                    # Recheck the current job state under the lock.
                    pass
        async with admission:
            response = await handle(request, pending)
        if not isinstance(response, tuple):
            return response
        # Keep slow text providers outside admission and off the GPU.
        data, metadata = response
        try:
            score = json.loads(gzip.decompress(data))
            if not score.get("lyricWords"):
                text = await upload_lyrics(metadata, score["duration"])
                words = lyric_words(text, score) if text else None
                if words:
                    score.update(lyricWords=words, lyricsSource=text["source"])
                    data = gzip.compress(json.dumps(score, separators=(",", ":")).encode(), compresslevel=1)
        except Exception:
            pass  # Optional text must not discard a completed score.
        return score_response(request, data)

    async def release(key, call_id):
        await store.pop.aio(key, None)
        await store.pop.aio(("catalog", key[1]), None)
        if (await store.get.aio("busy") or (None,))[0] == call_id:
            await store.pop.aio("busy", None)

    async def handle(request, pending):
        token = request.headers.get("x-job")
        if token:
            if not re.fullmatch("[a-f0-9]{64}", token) or request.method == "POST":
                raise HTTPException(400)
            key = ("job", hashlib.sha256(token.encode()).digest())
            entry = await store.get.aio(key)
            if not entry or entry[1] < time.time():
                raise HTTPException(404)
            # A concurrent DELETE or completed poll takes precedence over old progress.
            if pending is not None and len(entry) == 2:
                return pending

            scores = modal.Queue.from_name("freetune-scores-v1")
            if len(entry) == 3:
                result = entry[2]
                if request.method == "DELETE":
                    await scores.get.aio(partition=result, block=False)
                    await release(key, entry[0])
                    return Response(status_code=204)
            else:
                call = modal.FunctionCall.from_id(entry[0])
            if request.method == "DELETE":
                if (await store.get.aio("busy") or (None,))[0] == entry[0]:
                    await call.cancel.aio(terminate_containers=True)
                await release(key, entry[0])
                return Response(status_code=204)
            try:
                if len(entry) == 2:
                    result = await call.get.aio(timeout=0)
            except TimeoutError:
                return Response(status_code=202)
            except Exception as exc:
                print("Job failed:", type(exc).__name__, flush=True)
                await release(key, entry[0])
                raise HTTPException(502)
            if not result:
                await release(key, entry[0])
                raise HTTPException(422)
            if len(entry) == 2:
                await store.put.aio(key, (*entry, result))
                if (await store.get.aio("busy") or (None,))[0] == entry[0]:
                    await store.pop.aio("busy", None)
            # Each receipt has one score. Only DELETE should consume it.
            data = await anext(scores.iterate.aio(partition=result), None)
            if not data:
                raise HTTPException(410)
            catalog_job = await store.get.aio(("catalog", key[1]))
            if isinstance(catalog_job, dict):
                return data, catalog_job
            if catalog_job:
                score = json.loads(gzip.decompress(data))
                return await publish(request, *catalog_job, score, "miss")
            return score_response(request, data)

        device = request.headers.get("x-install", "")
        if not re.fullmatch("[a-f0-9]{32}", device) or request.method == "DELETE":
            raise HTTPException(400)
        await available(device, register=request.method == "GET")
        if request.method == "GET":
            if "x-size" in request.headers:
                size = request.headers["x-size"]
                digest = request.headers.get("x-sha256", "")
                if not re.fullmatch("[0-9]{1,9}", size) or not 4096 <= int(size) <= MAX_BYTES:
                    raise HTTPException(413)
                if not re.fullmatch("[a-f0-9]{64}", digest):
                    raise HTTPException(400)
                if len(uploads) >= 6 or sum(u["size"] for u in uploads.values()) + int(size) > 2 * MAX_BYTES:
                    raise HTTPException(503)
                key = secrets.token_hex(32)
                ticket = secrets.token_hex(32)
                uploads[key] = dict(size=int(size), digest=digest, device=device, parts={}, job=ticket)
                refresh(key)
                return JSONResponse({"maxBytes": MAX_BYTES, "upload": key, "partBytes": PART, "job": ticket},
                                    headers={"Cache-Control": "no-store"})
            return JSONResponse({"maxBytes": MAX_BYTES}, headers={"Cache-Control": "no-store"})
        ticket = None
        if "x-upload" in request.headers:
            key = request.headers["x-upload"]
            item = uploads.get(key)
            if not item or item["device"] != device:
                raise HTTPException(410)
            count = (item["size"] + PART - 1) // PART
            if len(item["parts"]) != count:
                raise HTTPException(409)
            remove(key)
            ticket = item["job"]
            audio = b"".join(item["parts"][i] for i in range(count))
            item["parts"].clear()
            if hashlib.sha256(audio).hexdigest() != item["digest"]:
                raise HTTPException(422)
        else:
            length = request.headers.get("content-length")
            if not length or not length.isdigit() or int(length) > MAX_BYTES + 4096:
                raise HTTPException(413)
            async with request.form(max_files=1, max_fields=0) as form:
                file = form.get("audio")
                if not file or not 4096 <= file.size <= MAX_BYTES:
                    raise HTTPException(422)
                audio = await file.read()
        if not (audio.startswith((b"ID3", b"RIFF", b"fLaC", b"OggS", b"caff"))
                or audio[4:8] in (b"ftyp", b"moov", b"mdat") or
                (audio[0] == 255 and audio[1] >= 224)):
            raise HTTPException(415)
        metadata = None
        if request.headers.get("x-lyrics") == "1":
            try:
                metadata = await asyncio.to_thread(upload_metadata, audio, request.headers.get("x-track"))
            except Exception:
                pass
        return await submit(request, device, audio, metadata, ticket=ticket)

    async def submit(request, device, audio, catalog_job=None, ticket=None):
        if await request.is_disconnected():
            raise HTTPException(400)
        token = ticket or secrets.token_hex(32)
        key = ("job", hashlib.sha256(token.encode()).digest())
        await quota(store, device, reserve=True, reservation=key[1].hex())
        call = await worker.spawn.aio(audio, key[1].hex())
        try:
            entry = (call.object_id, time.time() + JOB_SECONDS)
            if catalog_job:
                await store.put.aio(("catalog", key[1]), catalog_job)
            await store.put.aio(key, entry)
            await store.put.aio("busy", (call.object_id, time.time() + BUSY_SECONDS))
        except (Exception, asyncio.CancelledError):
            await call.cancel.aio(terminate_containers=True)
            await release(key, call.object_id)
            raise
        body = {"job": token}
        if catalog_job and not isinstance(catalog_job, dict):
            body["hash"] = catalog_job[0]
        return JSONResponse(body, status_code=202, headers={"Cache-Control": "no-store"})

    return api
