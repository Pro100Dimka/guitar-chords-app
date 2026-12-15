"""Render an offline, per-note score comparison on a frozen reference timeline."""
import argparse
import bisect
import hashlib
import json
from pathlib import Path

from compare_frozen_score import assignments, evaluate, events, score
from score_metrics import match


def build(reference, before, after, duration, count, validated):
    ref, bars = reference['notes'], reference['bars']
    old, new = events(before, duration, False), events(after, duration, False)
    previous, current = assignments(ref, old), assignments(ref, new)
    rows = []
    for r in ref:
        if r[4] >= count:
            continue
        rows.append({'bar': r[4] + 1, 'reference': r, 'before': previous.get(id(r)),
                     'after': current.get(id(r)), 'time': r[0]})
    taken_old = {id(n) for n in previous.values()}
    taken_new = {id(n) for n in current.values()}
    old_extra = [n for n in old if id(n) not in taken_old]
    new_extra = [n for n in new if id(n) not in taken_new]
    def bar(n):
        return bisect.bisect_right(bars, n[0] + .05) - 1
    linked = {}
    for i in range(count):
        a = [n for n in old_extra if bar(n) == i]
        b = [n for n in new_extra if bar(n) == i]
        linked.update({id(x): y for x, y in match(a, b, .05)})
    used = {id(n) for n in linked.values()}
    for n in old_extra:
        if 0 <= bar(n) < count:
            rows.append({'bar': bar(n) + 1, 'reference': None, 'before': n,
                         'after': linked.get(id(n)), 'time': n[0]})
    for n in new_extra:
        if id(n) not in used and 0 <= bar(n) < count:
            rows.append({'bar': bar(n) + 1, 'reference': None, 'before': None,
                         'after': n, 'time': n[0]})
    # Display linking must obey the same uniqueness rule as evaluation.
    for side in ['before', 'after']:
        ids = [id(row[side]) for row in rows if row[side] is not None]
        assert len(ids) == len(set(ids)), 'A displayed event was reused'
    def presented(n, tab):
        if n is None:
            return None
        # Canonical scorer rows: time/end/pitch/value/sounding/kind/track/
        # acoustic-onset/string. Fingering is not stored at indices 5 and 6.
        track = [tab, *tab.get('tracks', [])][n[6]]
        tuning = track.get('tuning', [40, 45, 50, 55, 59, 64])
        fret = n[2] - tuning[n[8]]
        bar_index = beat = None
        grid = track.get('grid', [])
        if not track.get('unmetered', tab.get('unmetered')):
            if grid:
                origin = grid[0]['beats'][0]
                scale = track.get('sourceTempo', track['tempo']) / tab['tempo']
                time = origin + (n[0] - origin) / scale
                index = max(0, bisect.bisect_right([b['beats'][0] for b in grid], time + 1e-8) - 1)
                times = grid[index]['beats']
                j = min(len(times) - 2, max(0, bisect.bisect_right(times, time + 1e-8) - 1))
                bar_index = index + 1
                beat = 1 + j + (time - times[j]) / (times[j + 1] - times[j])
            else:
                unit = 96 / track.get('beatUnit', 4)
                width = track['beatsPerBar'] * unit
                tick = (n[0] - track.get('audioOffset', 0)) * tab['tempo'] * 24 / 60
                bar_index = int(tick // width) + 1
                beat = 1 + (tick % width) / unit
        return [*n, fret, bar_index, beat]
    for row in rows:
        row['before'] = presented(row['before'], before)
        row['after'] = presented(row['after'], after)
    comparison = evaluate(reference, before, after, duration, validated)
    return {'rows': sorted(rows, key=lambda r: (r['bar'], r['time'])),
            'bars': bars[:count], 'metrics': [dict((k, v) for k, v in r.items() if k != 'notes')
                                            for r in comparison['bars'][:count]],
            'beforeTempo': before['tempo'], 'afterTempo': after['tempo']}


PAGE = r'''<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FreeTune — ноты первых тактов</title>
<style>
:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{max-width:1300px;margin:24px auto;padding:0 16px}
h1{font-size:24px}p{line-height:1.5}.controls{display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin:20px 0}
select{font:inherit;padding:6px}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{text-align:left;border-bottom:1px solid #8885;padding:9px;vertical-align:top}th{position:sticky;top:0;background:Canvas}
.small{font-size:12px;opacity:.8;white-space:nowrap}.good{color:#19844d}.bad{color:#cc4234}.warn{color:#ba7700}
#summary{font-weight:600}.scroll{overflow:auto}details{margin:20px 0}code{font-size:12px;overflow-wrap:anywhere}
@media print{th{position:static}.controls{display:none}body{font-size:10px}tr{break-inside:avoid}}
</style><h1>Ноты первых тактов: GP5 и FreeTune</h1>
<p>Сравнение на одной замороженной временной карте. Точное совпадение высоты и атаки — окно 50 мс, взаимно однозначно.
Длительности сравниваются как музыкальные значения, независимо от акустического затухания.
Струна и лад показаны отдельно: другая аппликатура сама по себе не означает ошибку высоты.
Струны пронумерованы от тонкой (1) к толстой (6).</p>
<p><strong>Основная ошибка пульса и музыкальных длительностей ещё не устранена.</strong>
«Нет в GP5» означает расхождение с эталоном; соответствие всей аранжировки записи ещё не подтверждено.
Новая версия здесь — повторное выполнение обработки сохранённого native JSON iPhone, включая сохранение и открытие партитуры.</p>
<div class="controls"><label>Такт <select id="bar"></select></label>
<label><input id="changes" type="checkbox"> Только изменения между версиями</label></div>
<p id="summary"></p><div class="scroll"><table><thead><tr>
<th>Позиция GP5 / время</th><th>Эталон GP5</th><th>Исходный iPhone</th><th>Новая обработка</th><th>Различие</th>
</tr></thead><tbody id="rows"></tbody></table></div>
<details><summary>Метод и контрольные суммы</summary><pre id="method" style="white-space:pre-wrap"></pre></details>
<script>
const data=__DATA__;
const names=['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
function pitch(m){return names[m%12]+(Math.floor(m/12)-1)}
function value(q){for(const [factor,suffix] of [[1,''],[1.5,' с точкой'],[2/3,' триоль'],[4/5,' квинтоль']]){
for(let den=1;den<=128;den*=2)if(Math.abs(q-4/den*factor)<1e-6)return '1/'+den+suffix;}return q.toFixed(3)+' четверти';}
function cell(n,ref){if(!n)return '—';const t=ref?n[0]:n[7],string=ref?n[5]:n[8],fret=ref?n[6]:n[9];
return pitch(n[2])+' · '+value(n[3])+'<div class="small">струна '+(6-string)+', лад '+fret+
(t==null?'':'; атака '+t.toFixed(3)+' с')+'</div>'+(!ref?'<div class="small">'+(n[10]==null?'Без измеренной сетки':'В сетке: такт '+n[10]+', доля '+n[11].toFixed(2))+'</div>':'');}
const barSelect=document.querySelector('#bar');
for(let i=0;i<=data.bars.length;i++){const o=document.createElement('option');o.value=i;o.textContent=i||'Все';barSelect.append(o)}barSelect.value='1';
function render(){const selected=+barSelect.value,only=document.querySelector('#changes').checked;
const metrics=data.metrics.filter(m=>!selected||m.bar===selected);const sum=(side,key)=>metrics.reduce((s,m)=>s+m[side][key],0);
const total=metrics.reduce((s,m)=>s+m.before.matches+m.before.missed,0);
document.querySelector('#summary').textContent='Совпадения: '+sum('before','matches')+' → '+sum('after','matches')+' / '+total+
'; нет в GP5: '+sum('before','extra')+' → '+sum('after','extra')+'; потеряно прежних совпадений: '+metrics.reduce((s,m)=>s+m.previously_correct_notes_lost,0)+
'; исправлено длительностей прежних совпадений: '+metrics.reduce((s,m)=>s+m.written_durations_fixed_on_previously_matched_notes,0)+'.';
const body=document.querySelector('#rows');body.replaceChildren();
for(const row of data.rows){if(selected&&row.bar!==selected)continue;
const changed=JSON.stringify(row.before)!==JSON.stringify(row.after);if(only&&!changed)continue;
const r=row.reference,a=row.before,b=row.after;let label='',style='';
if(r){if(!a&&b){label='Восстановлена';style='good'}else if(a&&!b){label='Потеряна';style='bad'}
else if(!b){label='Нет совпадения';style='bad'}else if(Math.abs(b[3]-r[3])>1/48+1e-9){label='Другая музыкальная длительность';style='warn'}else{label='Высота, атака и длительность совпали';style='good'}}
else if(a&&!b){label='Убрана нота вне GP5';style='good'}else{label='Нет в GP5';style='warn'}
const tr=document.createElement('tr');const fraction=r?(r[0]-data.bars[row.bar-1])/(data.bars[row.bar]?data.bars[row.bar]-data.bars[row.bar-1]:data.lastBarWidth):null;
const position=fraction==null?'—':data.referenceMeter?'доля '+(1+fraction*data.referenceMeter[0]).toFixed(2):(fraction*100).toFixed(1)+'% времени такта';
const contents=['такт '+row.bar+', '+position+'<div class="small">'+row.time.toFixed(3)+' с</div>',cell(r,true),cell(a,false),cell(b,false),label];
contents.forEach((html,i)=>{const td=document.createElement('td');td.innerHTML=html;if(i===4)td.className=style;tr.append(td)});body.append(tr);}}
barSelect.addEventListener('change',render);document.querySelector('#changes').addEventListener('change',render);
document.querySelector('#method').textContent=JSON.stringify(data.method,null,2);render();
</script></html>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['reference', 'alignment', 'before', 'after', 'output']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--duration', type=float, required=True)
    parser.add_argument('--bars', type=int, default=8)
    parser.add_argument('--reference-meter', help='Optional uniform GP meter for this evaluated range, e.g. 4/4; otherwise display elapsed bar fraction')
    args = parser.parse_args()
    alignment = json.loads(args.alignment.read_text(encoding='utf-8'))
    raw = args.reference.read_bytes()
    if hashlib.sha256(raw).hexdigest() != alignment['aligned_reference_sha256']:
        parser.error('Frozen reference checksum changed')
    reference = json.loads(raw)
    if not 1 <= args.bars <= len(reference['bars']):
        parser.error('Invalid bar range')
    if not set(range(args.bars)) <= set(alignment['validated_bar_indices']):
        parser.error('Requested reference alignment is not validated')
    data = build(reference, score(args.before), score(args.after), args.duration,
                 args.bars, set(alignment['validated_bar_indices']))
    meter = None
    if args.reference_meter:
        try:
            meter = [int(v) for v in args.reference_meter.split('/')]
            if len(meter) != 2 or not all(1 <= v <= 32 for v in meter):
                raise ValueError()
        except ValueError:
            parser.error('Invalid reference meter')
    data['referenceMeter'] = meter
    end = reference['bars'][args.bars] if args.bars < len(reference['bars']) else args.duration
    data['lastBarWidth'] = end - data['bars'][-1]
    data['method'] = {'alignment': alignment, 'duration_seconds': args.duration,
                      'reference_meter_for_display_only': meter,
                      'sha256': {name: hashlib.sha256(getattr(args, name).read_bytes()).hexdigest()
                                 for name in ['reference', 'before', 'after']}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(PAGE.replace('__DATA__', json.dumps(data, ensure_ascii=False).replace('<', '\\u003c')),
                           encoding='utf-8')
    print(json.dumps({'displayed_rows': len(data['rows']), 'output': str(args.output)}))


if __name__ == '__main__':
    main()
