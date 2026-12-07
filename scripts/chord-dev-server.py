"""Loopback-only Dev bridge. Analyzes one desktop-selected file, never request paths."""
import argparse, hashlib, importlib.util, json, os, shutil, subprocess, sys, tempfile, threading
from email.parser import BytesParser
from email.policy import default as email_policy
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--config", type=Path, required=True)
args = parser.parse_args()
busy = threading.Lock()
spec = importlib.util.spec_from_file_location("groq_evaluation", Path(__file__).with_name("transcribe-song-groq.py"))
groq = importlib.util.module_from_spec(spec)
spec.loader.exec_module(groq)

class Handler(BaseHTTPRequestHandler):
    def reply(self, code, value):
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try: self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError): pass
    def do_GET(self):
        if self.path != "/status": return self.reply(404, {"code":"NotFound"})
        self.reply(200, {"ready":True,"mode":"desktop file preview"})
    def do_POST(self):
        if self.path == "/transcribe": return self.transcribe()
        if self.path != "/analyze": return self.reply(404, {"code":"NotFound"})
        if self.headers.get("Content-Length", "0") != "0" or self.headers.get("Transfer-Encoding"):
            return self.reply(400, {"code":"UnexpectedBody"})
        if not busy.acquire(blocking=False): return self.reply(429, {"code":"Busy"})
        try:
            config = json.loads(args.config.read_text(encoding="utf-8-sig"))
            audio, library = Path(config["audio"]).resolve(), Path(config["library"]).resolve()
            if not audio.is_file() or not library.is_file(): raise ValueError("Missing configured input")
            temp_root = Path(tempfile.gettempdir()).resolve()
            with tempfile.TemporaryDirectory(dir=temp_root, prefix="freetune-dev-chords-") as temporary:
                directory = Path(temporary).resolve()
                assert directory.is_relative_to(temp_root)
                snapshot = directory / ("engine" + library.suffix)
                shutil.copyfile(library, snapshot)
                output = directory / "result.json"
                command = [
                    sys.executable, str(Path(__file__).with_name("analyze-local-song.py")),
                    str(audio), "--library", str(snapshot), "--output", str(output),
                ]
                guitar_model = config.get("guitarModel")
                if guitar_model:
                    model = Path(guitar_model).resolve()
                    command.extend(["--guitar-model", str(model), "--defer-theory"])
                subprocess.run(
                    command, check=True, capture_output=True,
                    timeout=900 if guitar_model else 180,
                )
                result = json.loads(output.read_text(encoding="utf-8"))
            result.update(title=config.get("title", audio.stem), artist=config.get("artist", ""))
            if config.get("lyricsDraft"):
                lyrics = json.loads(Path(config["lyricsDraft"]).read_text(encoding="utf-8"))
                with audio.open("rb") as source:
                    digest = hashlib.file_digest(source, "sha256").hexdigest()
                if lyrics.get("audioSha256") != digest or abs(lyrics["duration"] - result["duration"]) > 0.1:
                    raise ValueError("Lyrics do not match the configured audio")
                result["lyricWords"] = lyrics["words"]
            self.reply(200, result)
        except Exception as error:
            print(type(error).__name__, flush=True)
            self.reply(503, {"code":"DevBridgeUnavailable"})
        finally: busy.release()
    def transcribe(self):
        # Development only: no provider key or arbitrary filename is accepted from the client.
        key = os.environ.get("GROQ_API_KEY", "")
        if not key: return self.reply(503, {"code":"LyricsUnavailable"})
        try: length = int(self.headers.get("Content-Length", "0"))
        except ValueError: return self.reply(400, {"code":"InvalidAudio"})
        content_type = self.headers.get("Content-Type", "")
        if not 1 <= length <= 26_000_000 or self.headers.get("Transfer-Encoding") or not content_type.startswith("multipart/form-data;"):
            return self.reply(400, {"code":"InvalidAudio"})
        if not busy.acquire(blocking=False): return self.reply(429, {"code":"Busy"})
        try:
            self.connection.settimeout(45)
            data = self.rfile.read(length)
            if len(data) != length: raise ValueError("Incomplete upload")
            message = BytesParser(policy=email_policy).parsebytes(
                ("Content-Type: " + content_type + "\r\nMIME-Version: 1.0\r\n\r\n").encode() + data)
            parts = list(message.iter_parts())
            if len(parts) != 1 or parts[0].get_param("name", header="content-disposition") != "audio":
                raise ValueError("Invalid multipart")
            audio = parts[0].get_payload(decode=True)
            if not audio or len(audio) > groq.MAX_BYTES: raise ValueError("Invalid audio size")
            with tempfile.TemporaryDirectory(prefix="freetune-lyrics-") as directory:
                path = Path(directory) / "audio.m4a"
                path.write_bytes(audio)
                result = groq.transcribe_song(path, key)
            self.reply(200, result)
        except groq.TranscriptionQuota:
            self.reply(429, {"code":"LyricsQuota"})
        except Exception:
            self.reply(503, {"code":"LyricsUnavailable"})
        finally: busy.release()
    def log_message(self, *args): pass

print("FreeTune chord Dev bridge: 127.0.0.1:8767", flush=True)
ThreadingHTTPServer(("127.0.0.1", 8767), Handler).serve_forever()
