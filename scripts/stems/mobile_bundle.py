"""Stage only the shared phone decoder, without desktop commands and exporters."""
import ast
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
MODULES = ("mobile_score score separate cleanup guitar_parts profiles polish "
           "reflections pulse notation phrases fretboard drum_score vocal_score performance_passes").split()
DESKTOP = {
    "separate": {"optimized", "CpuNetwork", "session", "decode", "split_types",
                 "digest", "cache_key", "previous", "compact_tracks", "main"},
    "score": {"validate", "play_times", "render", "save_wav", "view",
              "_json_scalar", "save", "transcribe"},
    "vocal_score": {"boundaries", "attach", "notes", "analyse_voice", "refine"},
}


def mobile_source(name):
    tree = ast.parse((ROOT / (name + ".py")).read_text(encoding="utf-8"))
    tree.body = [stmt for stmt in tree.body
                 if getattr(stmt, "name", "") not in DESKTOP.get(name, ())
                 and not (isinstance(stmt, ast.If) and "__name__" in ast.unparse(stmt.test))]
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef)) and ast.get_docstring(node) is not None:
            node.body.pop(0)
    code = ast.unparse(tree) + "\n"
    compile(code, name+".py", "exec")
    return code


def stage(folder, modules=MODULES):
    folder.mkdir(parents=True, exist_ok=True)
    for name in modules:
        (folder / (name + ".py")).write_bytes(mobile_source(name).encode("utf-8"))


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
