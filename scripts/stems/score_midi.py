"""Standard MIDI File type 1. One track per detected guitar, no new attacks on ties."""
from struct import pack


def vlq(value):
    out = [value & 127]
    value >>= 7
    while value:
        out.append(128 | (value & 127))
        value >>= 7
    return bytes(reversed(out))


def track(events, end):
    out = bytearray()
    cursor = 0
    for tick, priority, event in sorted(events):
        out.extend(vlq(tick-cursor))
        out.extend(event)
        cursor = tick
    out.extend(vlq(end-cursor)+b"\xff\x2f\x00")
    return b"MTrk"+pack(">I",len(out))+out


def midi(score):
    grid = score["clock"]
    beats = grid["pulseTicks"]
    num, den = grid["meter"]
    meta = [(0,0,bytes([255,88,4,num,den.bit_length()-1,24,8]))]
    for bar in grid["bars"]:
        for j,(a,b) in enumerate(zip(bar["beats"],bar["beats"][1:])):
            # Preserve the measured beat clock, including tempo changes.
            us = round((b-a)*1e6*score["ppq"]/beats)
            meta.append((bar["tick"]+j*beats,1,b"\xff\x51\x03"+us.to_bytes(3,"big")))
    end = bar["tick"]+bar["ticks"]
    parts = [track(meta,end)]
    for i, part in enumerate(score["tracks"]):
        name = f"Guitar {i+1}".encode("ascii")
        events = [(0,-2,b"\xff\x03"+vlq(len(name))+name)]
        for s in range(6):
            events.append((0,-1,bytes([192+s,25])))
        # One channel per string within a dedicated MIDI port per guitar.
        events.append((0,-3,bytes([255,33,1,i])))
        for n in part["notes"]:
            channel = n["string"]-1
            pitch = n["midi"]
            velocity = max(1,min(127,round(115*n["strength"])))
            events.append((n["tick"],1,bytes([144+channel,pitch,velocity])))
            events.append((n["tick"]+n["ticks"],0,bytes([128+channel,pitch,0])))
        parts.append(track(events,end))
    if score.get("drums"):
        from drum_score import DESKTOP_KIT as KIT
        # Set channel volume before the first hit, preserving relative velocities.
        events = [(0,-2,b"\xff\x03\x05Drums"), (0,-1,bytes([0xb9,7,127]))]
        for hit in score["drums"]:
            pitch = KIT[hit["lane"]][1]
            events.append((hit["tick"],1,bytes([0x99,pitch,hit["velocity"]])))
            events.append((hit["tick"]+hit["ticks"],0,bytes([0x89,pitch,0])))
        parts.append(track(events,end))
    if score.get("vocals"):
        events = [(0,-2,b"\xff\x03\x06Vocals"), (0,-1,bytes([0xcf,25]))]
        for n in score["vocals"]:
            events.append((n["tick"],1,bytes([0x9f,n["midi"],n["velocity"]])))
            events.append((n["tick"]+n["ticks"],0,bytes([0x8f,n["midi"],0])))
        parts.append(track(events,end))
    return b"MThd"+pack(">IHHH",6,1,len(parts),score["ppq"])+b"".join(parts)
