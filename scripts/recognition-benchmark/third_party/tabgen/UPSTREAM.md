Source: https://github.com/aguilasa/tabgen/tree/e2f39926380160f0b9ee38663318e9e546216671/tabgen
The complete upstream Python package is included unchanged. See LICENSE.
The standalone CLI uses the dependencies in the [upstream pyproject.toml](https://github.com/aguilasa/tabgen/blob/e2f39926380160f0b9ee38663318e9e546216671/pyproject.toml).
Run `python -m tabgen.cli.main export --help` from the parent directory.

The existing FreeTune adapter uses only a subset of the package.
Install its additional runtime dependencies alongside the FreeTune audio environment with
python -m pip install --no-deps --target %USERPROFILE%\.cache\freetune-stems\tabgen-e2f39926 basic-pitch==0.4.0 pretty_midi==0.2.11.post0 mido==1.3.3 mir_eval==0.8.2 importlib_resources==7.1.0
