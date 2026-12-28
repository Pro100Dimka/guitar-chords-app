import { chordShapes, chordShapeAt } from "../screens/song/chords";
import { audioAssetBase64 } from "./audio-asset-codec";
export const recordedChordFrets: Record<string, (number | null)[]> = {
  C: [null, 3, 2, 0, 1, 0],
  Cm: [null, 3, 5, 5, 4, 3],
  "C#": [null, 4, 6, 6, 6, 4],
  "C#m": [null, 4, 6, 6, 5, 4],
  D: [null, null, 0, 2, 3, 2],
  Dm: [null, null, 0, 2, 3, 1],
  "D#": [null, 6, 8, 8, 8, 6],
  "D#m": [null, 6, 8, 8, 7, 6],
  E: [0, 2, 2, 1, 0, 0],
  Em: [0, 2, 2, 0, 0, 0],
  F: [1, 3, 3, 2, 1, 1],
  Fm: [1, 3, 3, 1, 1, 1],
  "F#": [2, 4, 4, 3, 2, 2],
  "F#m": [2, 4, 4, 2, 2, 2],
  G: [3, 2, 0, 0, 0, 3],
  Gm: [3, 5, 5, 3, 3, 3],
  "G#": [4, 6, 6, 5, 4, 4],
  "G#m": [4, 6, 6, 4, 4, 4],
  A: [null, 0, 2, 2, 2, 0],
  Am: [null, 0, 2, 2, 1, 0],
  "A#": [null, 1, 3, 3, 3, 1],
  "A#m": [null, 1, 3, 3, 2, 1],
  B: [null, 2, 4, 4, 4, 2],
  Bm: [null, 2, 4, 4, 3, 2]
};
export function selectedChordShape(chord: string, selected?: number) {
  const shapes = chordShapes(chord);
  const recorded = recordedChordFrets[chord];
  const index =
    selected !== undefined && shapes[selected]
      ? selected
      : recorded
        ? shapes.findIndex((frets) =>
            recorded.every((fret, string) => frets[string] === fret)
          )
        : -1;
  return chordShapeAt(chord, index);
}
const recordedAudio: Record<
  string,
  () => typeof import("../../assets/guitar-recordings/Am.json")
> = {
  C: () => require("../../assets/guitar-recordings/C.json"),
  Cm: () => require("../../assets/guitar-recordings/Cm.json"),
  "C#": () => require("../../assets/guitar-recordings/Csharp.json"),
  "C#m": () => require("../../assets/guitar-recordings/Csharpm.json"),
  D: () => require("../../assets/guitar-recordings/D.json"),
  Dm: () => require("../../assets/guitar-recordings/Dm.json"),
  "D#": () => require("../../assets/guitar-recordings/Dsharp.json"),
  "D#m": () => require("../../assets/guitar-recordings/Dsharpm.json"),
  E: () => require("../../assets/guitar-recordings/E.json"),
  Em: () => require("../../assets/guitar-recordings/Em.json"),
  F: () => require("../../assets/guitar-recordings/F.json"),
  Fm: () => require("../../assets/guitar-recordings/Fm.json"),
  "F#": () => require("../../assets/guitar-recordings/Fsharp.json"),
  "F#m": () => require("../../assets/guitar-recordings/Fsharpm.json"),
  G: () => require("../../assets/guitar-recordings/G.json"),
  Gm: () => require("../../assets/guitar-recordings/Gm.json"),
  "G#": () => require("../../assets/guitar-recordings/Gsharp.json"),
  "G#m": () => require("../../assets/guitar-recordings/Gsharpm.json"),
  A: () => require("../../assets/guitar-recordings/A.json"),
  Am: () => require("../../assets/guitar-recordings/Am.json"),
  "A#": () => require("../../assets/guitar-recordings/Asharp.json"),
  "A#m": () => require("../../assets/guitar-recordings/Asharpm.json"),
  B: () => require("../../assets/guitar-recordings/B.json"),
  Bm: () => require("../../assets/guitar-recordings/Bm.json")
};
const stringMidi = [40, 45, 50, 55, 59, 64];
export const recordedVoicings = Object.entries(recordedChordFrets).map(
  ([chord, frets]) => ({
    chord,
    key: frets
      .flatMap((fret, string) =>
        fret === null ? [] : [`${string}:${stringMidi[string] + fret}`]
      )
      .join(",")
  })
);
export const voicingKey = (notes: { frequency: number; string: number }[]) =>
  notes
    .map(
      (note) =>
        `${note.string}:${Math.round(69 + 12 * Math.log2(note.frequency / 440))}`
    )
    .join(",");
export function acousticBank(
  notes: { frequency: number; string: number }[],
  groups = [notes],
  preview = false,
  preparedSamples?: ReadonlyMap<
    string,
    (typeof import("../../assets/guitar-bank.json"))["samples"][number]
  >
) {
  const bank: typeof import("../../assets/guitar-bank.json") = require("../../assets/guitar-bank.json");
  const keys = new Set(groups.map(voicingKey));
  const samples = new Set<(typeof bank.samples)[number]>();
  notes.forEach(({ frequency, string }) => {
    const midi = 69 + 12 * Math.log2(frequency / 440);
    const distance = (sample: (typeof bank.samples)[number]) =>
      Math.abs(sample.midi - midi) * 10 + (sample.string === string ? 0 : 1);
    samples.add(
      bank.samples
        .filter((sample) => sample.string === string)
        .reduce((best, sample) =>
          distance(sample) < distance(best) ? sample : best
        )
    );
  });
  return {
    samples: [...samples].map(
      (sample) =>
        preparedSamples?.get(`${sample.string}:${sample.midi}`) ?? {
          ...sample,
          soft: audioAssetBase64(sample.soft),
          medium: audioAssetBase64(sample.medium)
        }
    ),
    impulse: audioAssetBase64(bank.impulse),
    wetGain: bank.wetGain,
    recordings: recordedVoicings.flatMap(({ chord, key }) => {
      if (!keys.has(key)) return [];
      const audio = recordedAudio[chord]();
      const unpack = (sample: (typeof audio.down)[number]) => ({
        ...sample,
        audio: audioAssetBase64(sample.audio)
      });
      return [
        {
          key,
          down: (preview ? audio.down.slice(0, 1) : audio.down).map(unpack),
          up: preview ? [] : audio.up.map(unpack)
        }
      ];
    })
  };
}

// Shared by rhythm practice and fingering previews in the Web Audio player.
export const acousticEngine = `function createAcousticPlayer(audio, prepared) {
  const output=audio.createGain();
  output.gain.value=.7;
  let wet,room,roomInput;
  function setRoom(level){
    if(level>0&&!room){
      wet=audio.createGain();room=audio.createConvolver();roomInput=audio.createGain();
      roomInput.channelCount=1;roomInput.channelCountMode='explicit';room.normalize=false;
      roomInput.connect(room);room.connect(wet);wet.connect(output);
    }
    if(wet)wet.gain.value=level||0;
  }
  const safety=audio.createDynamicsCompressor();
  safety.threshold.value=-2;safety.knee.value=2;safety.ratio.value=8;
  safety.attack.value=.003;safety.release.value=.18;
  output.connect(safety);safety.connect(audio.destination);
  let buffers=prepared?.buffers||[],recordings=prepared?.recordings||[],voices=[],seed=78;
  const cursors=new Map();
  if(prepared?.wetGain>0){setRoom(prepared.wetGain);room.buffer=prepared.impulse;}
  const sounding=new Set();
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const decode=encoded=>{
    if(typeof Uint8Array.fromBase64==='function')
      return audio.decodeAudioData(Uint8Array.fromBase64(encoded).buffer);
    const raw=atob(encoded),bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return audio.decodeAudioData(bytes.buffer);
  };
  const decoded=new Map();let impulseReady,loadToken=0;
  const bassCurves=new Map(),stringCurves=new Map();
  function cached(key,create){
    if(decoded.has(key))return decoded.get(key);
    const pending=create().catch(error=>{
      if(decoded.get(key)===pending)decoded.delete(key);
      throw error;
    });
    decoded.set(key,pending);
    return pending;
  }
  function cancelLoad(){loadToken++;}
  async function loadBank(bank){
    bassCurves.clear();stringCurves.clear();
    const token=++loadToken;setRoom(bank.wetGain);
    if(bank.wetGain>0)impulseReady??=decode(bank.impulse).then(buffer=>{room.buffer=buffer;}).catch(error=>{impulseReady=undefined;throw error;});
    const jobs=[],strings=[],chords=[],needed=new Set();
    bank.samples.forEach((sample,i)=>{
      const key=sample.string+':'+sample.midi;
      const softKey=key+':soft',mediumKey=key+':medium';
      if(sample.soft!==undefined)needed.add(softKey);
      if(sample.medium!==undefined)needed.add(mediumKey);
      jobs.push(async()=>{
        const [soft,medium]=await Promise.all([
          sample.soft===undefined?undefined:cached(softKey,()=>decode(sample.soft)),
          sample.medium===undefined?undefined:cached(mediumKey,()=>decode(sample.medium))
        ]);
        strings[i]={...sample,soft,medium};
      });
    });
    for(const recording of bank.recordings||[]){
      const result={key:recording.key,down:[],up:[]};
      chords.push(result);
      for(const direction of ['down','up']){
        recording[direction].forEach((sample,index)=>{
          const key=recording.key+':'+direction+':'+index;
          needed.add(key);
          jobs.push(async()=>{
            const buffer=await cached(key,()=>decode(sample.audio));
            result[direction][index]={buffer,level:sample.level};
          });
        });
      }
    }
    // Keep the same buffers the player needs, including shared in-flight
    // decodes. Voices finishing their fade retain their own source buffers.
    buffers=[];recordings=[];
    for(const key of decoded.keys())if(!needed.has(key))decoded.delete(key);
    // Bound base64 conversion and native requests. Fill the original slots
    // so that decode completion order never changes stroke rotation.
    let next=0;
    async function worker(){
      while(token===loadToken&&next<jobs.length)await jobs[next++]();
    }
    try{
      await Promise.all([impulseReady,...Array.from({length:Math.min(4,jobs.length)},worker)]);
      if(token===loadToken){buffers=strings;recordings=chords;}
    }catch(error){
      if(token===loadToken)cancelLoad();
      throw error;
    }
  }
  function liftAt(bass,age){
    const lift=6*(1-Math.exp(-age/.32))*Math.exp(-Math.max(age-2,0)/1.5)*(bass ? .45 : 1);
    return Math.pow(10,lift/20);
  }
  function levelAt(voice,age,lift){
    if(voice.recorded)return voice.level;
    return voice.level*(lift??liftAt(voice.bass,age))*(voice.muted?Math.exp(-Math.max(0,age-.006)*90):1);
  }
  function scheduleLevel(voice,duration){
    // Equal durations share the same gain multipliers. Keep attack strength,
    // mute and release timing separate for every voice.
    const curves=voice.bass?bassCurves:stringCurves;
    const curve=curves.get(duration);
    // A one-shot offline preview has no subsequent strokes to reuse it.
    const next=curve||prepared?null:new Float64Array(128);
    const gain=voice.gain.gain;
    gain.setValueAtTime(voice.level,voice.when);
    for(let i=0;i<128;i++){
      const age=duration*(i+1)/128;
      const lift=curve?curve[i]:liftAt(voice.bass,age);
      if(next)next[i]=lift;
      gain.linearRampToValueAtTime(levelAt(voice,age,lift),voice.when+age);
    }
    if(next)curves.set(duration,next);
  }
  const releaseSeconds=.22;
  function damp(voice,when,fade=releaseSeconds){
    if(!voice||voice.stoppedAt<=when+fade)return;
    if(when<=voice.when){voice.stoppedAt=when;voice.source.stop(when);return;}
    const gain=voice.gain.gain;
    const previousFade=voice.fadeDuration&&Math.max(0,Math.min(1,(when-voice.fadeStart)/voice.fadeDuration));
    const level=previousFade
      ? voice.fadeLevel*(.5+.5*Math.cos(Math.PI*previousFade))
      : levelAt(voice,when-voice.when);
    if(gain.cancelAndHoldAtTime)gain.cancelAndHoldAtTime(when);
    else {gain.cancelScheduledValues(when);gain.setValueAtTime(level,when);}
    for(let i=1;i<=24;i++)gain.linearRampToValueAtTime(level*(.5+.5*Math.cos(Math.PI*i/24)),when+fade*i/24);
    voice.fadeStart=when;voice.fadeLevel=level;voice.fadeDuration=fade;
    voice.source.stop(when+fade);voice.stoppedAt=when+fade;
  }
  function stop(){
    sounding.forEach(voice=>damp(voice,audio.currentTime));voices=[];seed=78;cursors.clear();
    return releaseSeconds+(wet?.gain.value>0?room.buffer?.duration||0:0)+safety.release.value;
  }
  function stroke(notes,hit,when,position,changed,pattern){
    if(!notes.length)return;
    if(changed){
      // Release the whole previous fingering before the new string sweep.
      const cutoff=Math.max(audio.currentTime+.002,when-.006);
      const release=Math.max(audio.currentTime,cutoff-.012);
      sounding.forEach(voice=>damp(voice,release,cutoff-release));
    }else if(hit==='X')sounding.forEach(voice=>damp(voice,when));
    const up=hit==='U',muted=hit==='X',six=pattern==='D-DU-UDU';
    const index=six?[0,-1,1,2,-1,3,4,5][position%8]:-1;
    const key=notes.map(note=>note.string+':'+Math.round(69+12*Math.log2(note.frequency/440))).join(',');
    const picked=/^[1-6]$/.test(hit),fingerstyle=/[1-6]/.test(pattern);
    const recording=['B','A'].includes(hit)||picked?null:recordings.find(item=>item.key===key);
    if(recording){
      const direction=up?'up':'down',cursorKey=key+direction,cursor=cursors.get(cursorKey)||0;
      const sample=recording[direction][cursor%recording[direction].length];cursors.set(cursorKey,cursor+1);
      const source=audio.createBufferSource(),gain=audio.createGain();source.buffer=sample.buffer;
      const strength=index>=0?[1,.87,.76,.80,.93,.75][index]:(position===0?1:up?.78:.88);
      const at=when+(index>=0?[0,.004,-.002,.006,-.001,.003][index]:0);
      const level=strength*Math.max(.708,Math.min(1.413,.08/sample.level));
      const voice={source,gain,when:at,level,recorded:true,stoppedAt:Infinity};
      gain.gain.setValueAtTime(level,at);source.connect(gain);gain.connect(output);
      let duration=sample.buffer.duration;
      if(muted){duration=.14;gain.gain.setValueAtTime(level,at+.025);gain.gain.exponentialRampToValueAtTime(.0001,at+duration);voice.stoppedAt=at+duration;}
      sounding.add(voice);source.onended=()=>{sounding.delete(voice);source.disconnect();gain.disconnect();};source.start(at);if(muted)source.stop(at+duration);
      return at+duration;
    }
    if(['B','A'].includes(hit)){
      const bass=notes.reduce((bass,note)=>note.frequency<bass.frequency?note:bass);
      notes=[hit==='B'?bass:notes.find(note=>note.string===2&&note!==bass)||notes.find(note=>note.string<=2&&note!==bass)||bass];
    }else if(picked)notes=notes.filter(note=>note.string===6-Number(hit));
    if(!notes.length)return;
    let ordered=up?[...notes].reverse().slice(0,index===3?4:3):notes;
    if(index===1)ordered=ordered.slice(1);
    const duration=(index>=0?[.065,.055,.034,.042,.060,.032][index]:(up?.037:.065))*(.94+random()*.12);
    const gaps=Array.from({length:Math.max(0,ordered.length-1)},()=>.8+random()*.4);
    const total=gaps.reduce((sum,value)=>sum+value,0);
    const strength=index>=0?[.9,.74,.58,.63,.82,.55][index]:(position%(pattern.length||8)===0?.9:up?.6:.76);
    const motion=index>=0?[1,.94,.95,1.04,1.02,.91][index]:1;
    const timing=index>=0?[0,.004,-.003,.005,.002,-.004][index]:0;
    let offset=0,end=when;
    ordered.forEach((note,i)=>{
      if(i)offset+=gaps[i-1]/total*duration;
      const midi=69+12*Math.log2(note.frequency/440);
      const distance=sample=>Math.abs(sample.midi-midi)+(sample.string===note.string?0:1000);
      const sample=buffers.reduce((best,item)=>distance(item)<distance(best)?item:best);
      const buffer=fingerstyle||up||(index===1&&note.string>=3)?sample.soft:sample.medium;
      const sourceMidi=buffer===sample.soft?(sample.softMidi??sample.midi):(sample.mediumMidi??sample.midi);
      const rate=Math.pow(2,(midi-sourceMidi)/12),at=when+offset+timing;
      damp(voices[note.string],at);
      const source=audio.createBufferSource(),gain=audio.createGain();
      source.buffer=buffer;source.playbackRate.value=rate;
      const voice={source,gain,when:at,level:.5/Math.sqrt(notes.length)*strength*motion*(.96+random()*.08)*[.82,.82,.94,1,1.08,1.08][note.string],bass:note.string===notes[0].string,muted,stoppedAt:Infinity};
      const noteDuration=muted?.11:buffer.duration/rate;
      scheduleLevel(voice,noteDuration);
      source.connect(gain);gain.connect(output);if(wet?.gain.value>0)gain.connect(roomInput);
      voices[note.string]=voice;sounding.add(voice);
      source.onended=()=>{sounding.delete(voice);source.disconnect();gain.disconnect();if(voices[note.string]===voice)voices[note.string]=null;};
      source.start(at);if(muted){source.stop(at+noteDuration);voice.stoppedAt=at+noteDuration;}
      end=Math.max(end,at+noteDuration+1.7);
    });
    return end;
  }
  async function renderPreview(notes){
    const key=notes.map(note=>note.string+':'+Math.round(69+12*Math.log2(note.frequency/440))).join(',');
    const recorded=recordings.find(item=>item.key===key);
    if(!notes.length||(!recorded&&!buffers.length))throw Error('Missing fingering audio');
    let duration=recorded?recorded.down[0].buffer.duration:0;
    if(!recorded)notes.forEach(note=>{
      const midi=69+12*Math.log2(note.frequency/440);
      const distance=sample=>Math.abs(sample.midi-midi)+(sample.string===note.string?0:1000);
      const sample=buffers.reduce((best,item)=>distance(item)<distance(best)?item:best);
      duration=Math.max(duration,sample.medium.duration/Math.pow(2,(midi-(sample.mediumMidi??sample.midi))/12));
    });
    const rate=audio.sampleRate;
    // The downstroke takes at most 69 ms plus compressor latency. Only
    // a wet mix needs extra frames for the convolution tail.
    const wetGain=wet?.gain.value||0;
    const offline=new OfflineAudioContext(2,Math.ceil((duration+.1+(wetGain>0?1.7:0))*rate),rate);
    const engine=createAcousticPlayer(offline,{buffers:buffers.slice(),recordings,impulse:room?.buffer,wetGain});
    engine.stroke(notes,'D',0,0,false,'D-------');
    const rendered=await offline.startRendering(),skip=Math.round(.006*rate),length=rendered.length-skip;
    const bytes=new Uint8Array(44+length*4),view=new DataView(bytes.buffer);
    const text=(at,value)=>{for(let i=0;i<value.length;i++)bytes[at+i]=value.charCodeAt(i);};
    text(0,'RIFF');view.setUint32(4,bytes.length-8,true);text(8,'WAVEfmt ');
    view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);
    view.setUint32(24,rate,true);view.setUint32(28,rate*4,true);view.setUint16(32,4,true);view.setUint16(34,16,true);
    text(36,'data');view.setUint32(40,length*4,true);
    const left=rendered.getChannelData(0),right=rendered.getChannelData(1);
    for(let i=0;i<length;i++){
      view.setInt16(44+i*4,Math.round(Math.max(-1,Math.min(1,left[i+skip]))*32767),true);
      view.setInt16(46+i*4,Math.round(Math.max(-1,Math.min(1,right[i+skip]))*32767),true);
    }
    if(typeof bytes.toBase64==='function')return bytes.toBase64();
    // Complete base64 triplets keep padding out of intermediate chunks.
    const chunks=[],size=16383;
    for(let i=0;i<bytes.length;i+=size)
      chunks.push(btoa(String.fromCharCode.apply(null,bytes.subarray(i,i+size))));
    return chunks.join('');
  }
  return {loadBank,cancelLoad,stroke,stop,renderPreview};
}`;
