"""Single-request CPU gateway. Only authenticated job handles can read or cancel results."""
import gzip
import hashlib
import re
import secrets
import time
from datetime import datetime, timezone

import modal
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import Response, JSONResponse

MAX_BYTES = 128 * 1024 * 1024
TOTAL = 7
PER_INSTALL = 2
JOB_SECONDS = 180


def slots(device):
    day = datetime.now(timezone.utc).date().isoformat()
    key = hashlib.sha256((day + device).encode()).hexdigest()
    return ([(day, i) for i in range(TOTAL)],
            [(day, key, i) for i in range(PER_INSTALL)])


async def quota(store, device, reserve=False):
    groups = slots(device)
    # One serialized gateway, plus atomic claims across rolling deployments.
    for keys in groups:
        if await store.contains.aio(keys[-1]):
            raise HTTPException(429)
    if reserve:
        for keys in reversed(groups):
            for key in keys:
                if await store.put.aio(key, True, skip_if_exists=True):
                    break
            else:
                raise HTTPException(429)


def create_api(worker, store):
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @api.api_route("/v1", methods=["POST", "GET", "DELETE"])
    async def analyze(request: Request):
        token = request.headers.get("x-job")
        if token:
            if not re.fullmatch("[a-f0-9]{64}", token) or request.method == "POST":
                raise HTTPException(400)
            key = ("job", hashlib.sha256(token.encode()).digest())
            entry = await store.get.aio(key)
            if not entry or entry[1] < time.time():
                raise HTTPException(404)
            call = modal.FunctionCall.from_id(entry[0])
            async def release():
                await store.pop.aio(key, None)
                if await store.get.aio("busy") == entry:
                    await store.pop.aio("busy", None)

            if request.method == "DELETE":
                await call.cancel.aio(terminate_containers=True)
                await release()
                return Response(status_code=204)
            try:
                result = await call.get.aio(timeout=0)
            except TimeoutError:
                return Response(status_code=202)
            except Exception as exc:
                print("Job failed:", type(exc).__name__, flush=True)
                await release()
                raise HTTPException(502)
            await release()
            if not result:
                raise HTTPException(422)
            scores = modal.Queue.from_name("freetune-scores-v1")
            data = await scores.get.aio(partition=result, block=False)
            if not data:
                raise HTTPException(410)
            return Response(gzip.decompress(data), media_type="application/json",
                            headers={"Cache-Control": "no-store"})

        device = request.headers.get("x-install", "")
        if not re.fullmatch("[a-f0-9]{32}", device) or request.method == "DELETE":
            raise HTTPException(400)
        busy = await store.get.aio("busy")
        if busy and busy[1] > time.time():
            raise HTTPException(503)
        await quota(store, device)
        if request.method == "GET":
            return JSONResponse({"maxBytes": MAX_BYTES}, headers={"Cache-Control": "no-store"})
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
        if await request.is_disconnected():
            raise HTTPException(400)
        await quota(store, device, reserve=True)
        token = secrets.token_hex(32)
        key = ("job", hashlib.sha256(token.encode()).digest())
        call = await worker.spawn.aio(audio)
        try:
            entry = (call.object_id, time.time() + JOB_SECONDS)
            await store.put.aio(key, entry)
            await store.put.aio("busy", entry)
        except Exception:
            await call.cancel.aio(terminate_containers=True)
            raise
        return JSONResponse({"job": token}, status_code=202, headers={"Cache-Control": "no-store"})

    return api
