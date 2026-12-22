"""Stage only the shared phone decoder, without desktop commands and exporters."""
import ast
import re
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
MODULES = ("mobile_score score separate cleanup guitar_parts profiles polish "
           "reflections pulse notation phrases fretboard bass_score drum_score vocal_score performance_passes").split()
DESKTOP = {
    "separate": {"optimized", "CpuNetwork", "session", "decode", "split_types",
                 "digest", "cache_key", "previous", "compact_tracks", "main", "windows"},
    "notation": {"trajectory", "_technique_hints"},
    "profiles": {"scene", "effects", "save_scene"},
    "score": {"validate", "play_times", "render", "save_wav", "view",
              "_json_scalar", "save", "transcribe"},
    "vocal_score": {"boundaries", "attach", "notes", "analyse_voice", "refine", "boundary_peaks", "articulated_runs"},
}


class PhoneBranches(ast.NodeTransformer):
    """Specialize the shipped decoder for its fixed entry points only."""

    def __init__(self, name):
        self.name = name

    def visit_If(self, node):
        test = ast.unparse(node.test)
        if self.name == "notation" and test == "not mobile":
            return None
        if self.name == "vocal_score" and "probabilities is not None" in test.split(" and "):
            # analyse_cpu supplies no phoneme model.
            return node.orelse
        if self.name == "separate":
            if test == "ACCELERATE":
                return None
            if test in ("diagnostics", "diagnostics and prepared is not original", "guitar_types"):
                return None
            if test == "not diagnostics":
                return node.body
        return self.generic_visit(node)

    def visit_Assign(self, node):
        if self.name == "separate" and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id in {"MODEL", "GPU", "TOOLS", "CPU_RUNTIME", "FAST_CPU", "ACCELERATE"}:
                return None
        return self.generic_visit(node)

    def visit_IfExp(self, node):
        if self.name == "separate" and ast.unparse(node.test) == "diagnostics":
            return node.orelse
        return self.generic_visit(node)

    def visit_ImportFrom(self, node):
        if self.name == "separate" and node.module == "profiles":
            node.names = [a for a in node.names if a.name not in DESKTOP["profiles"]]
        return node if node.names else None

    def visit_FunctionDef(self, node):
        if self.name == "separate" and node.name == "export":
            # mobile_score always supplies the native window producer.
            assert ast.unparse(node.args.defaults[0]) == "windows"
            node.args.defaults.pop(0)
        self.generic_visit(node)
        if self.name == "separate" and node.name == "refine":
            # The remainder exports desktop reports and example excerpts.
            end = next(i for i, child in enumerate(node.body)
                       if isinstance(child, ast.If) and ast.unparse(child.test) == "guitar.exists()")
            node.body = node.body[:end+1]
            statements = node.body[end].body
            stop = next(i for i, child in enumerate(statements) if isinstance(child, ast.Return))
            del statements[stop+1:]
        return node


def mobile_source(name):
    tree = ast.parse((ROOT / (name + ".py")).read_text(encoding="utf-8"))
    tree.body = [stmt for stmt in tree.body
                 if getattr(stmt, "name", "") not in DESKTOP.get(name, ())
                 and not (isinstance(stmt, ast.If) and "__name__" in ast.unparse(stmt.test))]
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef)) and ast.get_docstring(node) is not None:
            node.body.pop(0)
    PhoneBranches(name).visit(tree)
    # Compact only the generated sources. Refuse to ship if whitespace
    # inside a string or any other syntax would change the program.
    source = ast.unparse(tree) + "\n"
    code = re.sub(r"(?m)^ +", lambda m: " " * (len(m[0]) // 4), source)
    original = ast.dump(ast.parse(source))
    for candidate in (code.replace(", ", ","), code, source):
        if ast.dump(ast.parse(candidate)) == original:
            code = candidate
            break
    compile(code, name+".py", "exec")
    return code


def stage(folder, modules=MODULES):
    folder.mkdir(parents=True, exist_ok=True)
    for name in modules:
        (folder / (name + ".py")).write_bytes(mobile_source(name).encode("utf-8"))


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
