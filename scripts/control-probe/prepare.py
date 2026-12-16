"""Prepare an isolated RecognitionControl comparison in the CI checkout only."""

from pathlib import Path
import os
import shutil


def prepare(root: Path):
    folder = root / 'RecognitionControl'
    source = folder / 'RecognitionControl.swift'
    text = source.read_text()
    original = 'RecognitionControl(); RecognitionActivity()'
    assert text.count(original) == 1
    catalog = folder / 'ControlSymbols.xcassets'
    # A fresh lookup name avoids the original symbol's cached miss.
    shutil.copytree(catalog / 'RecognitionPick.symbolset', catalog / 'custom.pick.symbolset')
    variants = [
        ('UIKit', 'ProbeImage.symbol'),
        ('Bundle', 'Image("custom.pick", bundle: .main)'),
        ('Label', 'Label("Pick", image: "custom.pick")'),
        ('Template', 'ProbeImage.template'),
        ('System', 'Image(systemName: "music.mic")'),
    ]
    controls = []
    for index, (name, view) in enumerate(variants, 1):
        controls.append(f"""
struct Probe{name}: ControlWidget {{
  var body: some ControlWidgetConfiguration {{
    StaticControlConfiguration(kind: "com.freetune.probe.{name}") {{
      ControlWidgetButton("{index} {name}", action: RecognizeSongIntent()) {{ listening in
        if listening {{
          Image(systemName: "waveform")
          Text("Listening…")
        }} else {{
          {view}
        }}
      }}
    }}
    .displayName("{index} {name}")
  }}
}}
""")
    bundle = '; '.join(f'Probe{name}()' for name, _ in variants) + '; RecognitionActivity()'
    source.write_text(text.replace(original, bundle) + """
private enum ProbeImage {
  // A triangle means UIKit itself could not load the custom symbol.
  static let pick = UIImage(named: "RecognitionPick", in: Bundle.main,
                            with: UIImage.SymbolConfiguration(weight: .regular))
  static let symbol = pick.map { Image(uiImage: $0) } ?? Image(systemName: "exclamationmark.triangle")
  static let template = pick.map {
    Image(uiImage: $0.withRenderingMode(.alwaysTemplate)).renderingMode(.template)
  } ?? Image(systemName: "exclamationmark.triangle")
}
""" + ''.join(controls))


if __name__ == '__main__':
    if os.environ.get('GITHUB_ACTIONS') != 'true':
        raise SystemExit('Use only in an isolated Actions checkout')
    prepare(Path('ios'))
