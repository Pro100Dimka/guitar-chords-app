"""Fast source-guard checks with fake run metadata; no network or signing keys."""
from pathlib import Path
import tempfile,textwrap,json,os
from unittest.mock import patch
workflow=(Path(__file__).resolve().parents[1] / '.github/workflows/ios-distribution.yml').read_text(encoding='utf-8')
code=textwrap.dedent(workflow.split("python3 - <<'PY'\n",1)[1].split('\n          PY',1)[0])
compile(code,'signing-source-guard','exec')
base={'repository':{'full_name':'Pro100Dimka/guitar-chords-app'},'head_branch':'main','event':'workflow_dispatch','path':'.github/workflows/ios-application.yml','status':'completed','conclusion':'success','head_sha':'a'*40}
cases=[('main release',{}, {},True),('isolated dev',{'display_title':'Isolated FreeTune Dev '+'b'*40}, {'DEVICE_PREVIEW':'true','EXPECTED_SOURCE_COMMIT':'b'*40},True),('Dev archive without expected SHA',{'display_title':'Isolated FreeTune Dev '+'b'*40},{},False),('wrong Dev archive SHA',{'display_title':'Isolated FreeTune Dev '+'c'*40},{'DEVICE_PREVIEW':'true','EXPECTED_SOURCE_COMMIT':'b'*40},False),('branch export forbidden',{'display_title':'Isolated FreeTune Dev '+'b'*40}, {'EXPECTED_SOURCE_COMMIT':'b'*40},False),('dev upload forbidden',{}, {'DEVICE_PREVIEW':'true','UPLOAD_TO_APP_STORE':'true'},False),('bad SHA',{}, {'DEVICE_PREVIEW':'true','EXPECTED_SOURCE_COMMIT':'bad'},False),('untrusted workflow branch',{'head_branch':'codex/untrusted'}, {},False),('wrong workflow',{'path':'untrusted.yml'}, {},False),('failed archive',{'conclusion':'failure'}, {},False),('other repository',{'repository':{'full_name':'other/repo'}}, {},False)]
temp_root = Path(tempfile.gettempdir()).resolve()
with tempfile.TemporaryDirectory(dir=temp_root,prefix='dev-guard-test-') as directory:
 root=Path(directory).resolve();assert root.is_relative_to(temp_root)
 for name,run_update,env_update,ok in cases:
  (root/'source-run.json').write_text(json.dumps({**base,**run_update}),encoding='utf-8')
  out=root/'output';out.write_text('',encoding='utf-8')
  env={'RUNNER_TEMP':str(root),'GITHUB_OUTPUT':str(out),'GITHUB_REPOSITORY':'Pro100Dimka/guitar-chords-app','DEVICE_PREVIEW':'false','UPLOAD_TO_APP_STORE':'false',**env_update}
  refs=[{'ref':'refs/heads/codex/test','object':{'sha':'b'*40}}]
  accepted=True
  try:
   with patch.dict(os.environ,env,clear=True),patch('subprocess.check_output',return_value=json.dumps(refs).encode()): exec(code,{})
  except AssertionError: accepted=False
  assert accepted==ok,name
  if ok: assert out.read_text().strip()=='commit='+env.get('EXPECTED_SOURCE_COMMIT',base['head_sha']),name
  print('PASS',name)
 # A SHA from outside current owned codex branches must fail closed.
 env.update(DEVICE_PREVIEW='true',EXPECTED_SOURCE_COMMIT='c'*40)
 (root/'source-run.json').write_text(json.dumps({**base,'display_title':'Isolated FreeTune Dev '+'c'*40}),encoding='utf-8')
 try:
  with patch.dict(os.environ,env,clear=True),patch('subprocess.check_output',return_value=json.dumps(refs).encode()): exec(code,{})
 except AssertionError: print('PASS non-owned source rejected')
 else: raise AssertionError('Unowned source accepted')
