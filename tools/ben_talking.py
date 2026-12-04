"""Add a "Talking" clip (talking with his hands) to Ben's GLB, authored on his own rig.
  python3 tools/ben_talking.py public/label-world/assets/ben.glb
- Body, head, legs and fingers reuse the Idle clip's keys (same accessors, no extra bytes), so he
  keeps breathing and looking around.
- Upper arms, forearms and hands are re-aimed every frame (forward kinematics in glTF space):
  elbows bent, hands in front of the chest, palms facing each other and opening up on emphasis,
  right hand leading, left hand answering. Loops seamlessly over the Idle clip's length.
- Re-running replaces an existing Talking clip. A Mixamo "Talking" clip can replace it later
  (same bone names); the app plays whichever clip is named Talking.
"""
import json, struct, sys, math
import numpy as np

def qmul(a, b):
    ax, ay, az, aw = a; bx, by, bz, bw = b
    return np.array([aw*bx + ax*bw + ay*bz - az*by, aw*by - ax*bz + ay*bw + az*bx, aw*bz + ax*by - ay*bx + az*bw, aw*bw - ax*bx - ay*by - az*bz])
def qconj(q): return np.array([-q[0], -q[1], -q[2], q[3]])
def qrot(q, v): return qmul(qmul(q, np.array([v[0], v[1], v[2], 0.0])), qconj(q))[:3]
def qaxis(axis, ang):
    axis = np.asarray(axis, float); axis = axis / np.linalg.norm(axis); s = math.sin(ang / 2)
    return np.array([axis[0]*s, axis[1]*s, axis[2]*s, math.cos(ang / 2)])
def qfromto(u, v):
    u = u / np.linalg.norm(u); v = v / np.linalg.norm(v); d = float(np.dot(u, v))
    if d > 1 - 1e-9: return np.array([0, 0, 0, 1.0])
    if d < -1 + 1e-9:
        ax = np.cross(u, [1, 0, 0]); ax = ax if np.linalg.norm(ax) > 1e-6 else np.cross(u, [0, 1, 0]); return qaxis(ax, math.pi)
    c = np.cross(u, v); q = np.array([c[0], c[1], c[2], 1 + d]); return q / np.linalg.norm(q)
def qnorm(q): return q / np.linalg.norm(q)
def nlerp(a, b, t):
    if np.dot(a, b) < 0: b = -b
    return qnorm(a * (1 - t) + b * t)
def unit(v): v = np.asarray(v, float); return v / np.linalg.norm(v)

def main():
    path = sys.argv[1]
    data = open(path, 'rb').read()
    jlen = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + jlen])
    blen = struct.unpack_from('<I', data, 20 + jlen)[0]
    binary = bytearray(data[20 + jlen + 8:20 + jlen + 8 + blen])
    doc['animations'] = [a for a in doc['animations'] if a.get('name') != 'Talking']
    idle = next(a for a in doc['animations'] if a.get('name') == 'Idle')
    nodes, acc, views = doc['nodes'], doc['accessors'], doc['bufferViews']
    names = [n.get('name', '') for n in nodes]; idx = {n: i for i, n in enumerate(names)}
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', []): parent[c] = i

    def read(ai):
        a = acc[ai]; v = views[a['bufferView']]; n = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[a['type']]
        stride = v.get('byteStride', 4 * n); off = v.get('byteOffset', 0) + a.get('byteOffset', 0)
        assert a['componentType'] == 5126, 'float keys only'
        return np.array([struct.unpack_from('<' + 'f' * n, binary, off + i * stride) for i in range(a['count'])])

    rot_ch = {}
    for ch in idle['channels']:
        if ch['target']['path'] == 'rotation':
            s = idle['samplers'][ch['sampler']]; rot_ch[ch['target']['node']] = (read(s['input'])[:, 0], read(s['output']), s['input'], s['output'])
    t0 = min(c[0][0] for c in rot_ch.values()); t1 = max(c[0][-1] for c in rot_ch.values()); span = t1 - t0
    rest = lambda i: np.array(nodes[i].get('rotation', [0, 0, 0, 1.0]), float)
    trans = lambda i: np.array(nodes[i].get('translation', [0, 0, 0]), float)
    def local_idle(i, t):
        if i not in rot_ch: return rest(i)
        ts, qs, *_ = rot_ch[i]
        if t <= ts[0]: return qs[0]
        if t >= ts[-1]: return qs[-1]
        k = int(np.searchsorted(ts, t)) - 1; f = (t - ts[k]) / (ts[k + 1] - ts[k]); return nlerp(qs[k], qs[k + 1], f)
    def world(i, t, override):
        chain = []
        while i is not None: chain.append(i); i = parent.get(i)
        q = np.array([0, 0, 0, 1.0])
        for n in reversed(chain): q = qmul(q, override.get(n, local_idle(n, t)))
        return q

    FPS = 24; frames = int(round(span * FPS)); times = [t0 + span * k / frames for k in range(frames + 1)]
    TAU = 2 * math.pi
    out = {}
    for side, s, amp in (('Left', 1.0, 0.6), ('Right', -1.0, 1.0)):
        arm, fore, hand = idx[side + 'Arm'], idx[side + 'ForeArm'], idx[side + 'Hand']
        c_arm, c_fore, c_hand = trans(fore), trans(hand), trans(idx[side + 'HandMiddle1'])
        lateral_local = trans(idx[side + 'HandIndex1']) - trans(idx[side + 'HandPinky1'])
        keys = {arm: [], fore: [], hand: []}
        for t in times:
            p = (t - t0) / span
            ph = 1.9 if side == 'Left' else 0.0
            beat = math.sin(TAU * 6 * p + ph)                  # ~0.75 Hz speaking beat
            beat2 = math.sin(TAU * 6 * p + ph + 0.7)
            opening = 0.5 - 0.5 * math.cos(TAU * 2 * p + (math.pi if side == 'Left' else 0))  # palms open on emphasis
            sweep = math.sin(TAU * p + ph)
            ov = {}
            def aim(node, child_off, target, base):
                pw = world(parent[node], t, ov); w0 = qmul(pw, base); v = qrot(w0, child_off)
                w1 = qmul(qfromto(v, unit(target)), w0); ov[node] = qmul(qconj(pw), w1); return w1
            aim(arm, c_arm, (s * (0.20 + 0.10 * opening * amp + 0.04 * sweep), -1.0, 0.32 + 0.10 * beat * amp), local_idle(arm, t))
            fw = aim(fore, c_fore, (-s * (0.34 - 0.30 * opening * amp) + 0.06 * sweep * amp, 0.18 + 0.20 * beat * amp, 1.0), local_idle(fore, t))
            fdir = unit(qrot(fw, c_fore))
            hw = aim(hand, c_hand, fdir + np.array([0.0, 0.22 + 0.16 * beat2 * amp, 0.0]), local_idle(hand, t))
            # palm roll: thumb side up (palms facing each other), tilting outward to "open palms" on emphasis
            h = unit(qrot(hw, c_hand)); theta = 0.30 + 0.85 * opening * amp
            want = unit((s * math.sin(theta), math.cos(theta), 0.0)); have = qrot(hw, lateral_local)
            pw_ = lambda v: unit(v - np.dot(v, h) * h)
            a, b = pw_(have), pw_(want); ang = math.atan2(float(np.dot(np.cross(a, b), h)), float(np.dot(a, b)))
            hw = qmul(qaxis(h, ang), hw); ov[hand] = qmul(qconj(world(parent[hand], t, ov)), hw)
            for n in keys:
                q = qnorm(ov[n])
                if keys[n] and np.dot(keys[n][-1], q) < 0: q = -q
                keys[n].append(q)
        for n, qs in keys.items():
            qs[-1] = qs[0] if np.dot(qs[0], qs[-1]) >= 0 else -qs[0]  # seamless loop
            out[n] = np.array(qs)

    # Append accessors: one shared time input + one rotation output per re-aimed bone.
    def append(arr, typ):
        while len(binary) % 4: binary.append(0)
        off = len(binary); flat = arr.astype('<f4').tobytes(); binary.extend(flat)
        views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(flat)})
        a = {'bufferView': len(views) - 1, 'componentType': 5126, 'count': int(arr.shape[0]), 'type': typ}
        if typ == 'SCALAR': a['min'] = [float(arr.min())]; a['max'] = [float(arr.max())]
        acc.append(a); return len(acc) - 1
    t_acc = append(np.array(times, dtype=float).reshape(-1, 1), 'SCALAR')
    talking = {'name': 'Talking', 'channels': [], 'samplers': []}
    for ch in idle['channels']:
        node, path_ = ch['target']['node'], ch['target']['path']
        if path_ == 'rotation' and node in out:
            samp = {'input': t_acc, 'output': append(out[node], 'VEC4'), 'interpolation': 'LINEAR'}
        else:
            samp = dict(idle['samplers'][ch['sampler']])
        talking['samplers'].append(samp); talking['channels'].append({'sampler': len(talking['samplers']) - 1, 'target': dict(ch['target'])})
    doc['animations'].append(talking)
    while len(binary) % 4: binary.append(0)
    doc['buffers'] = [{'byteLength': len(binary)}]
    js = json.dumps(doc, separators=(',', ':')).encode(); js += b' ' * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(binary)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total)); f.write(struct.pack('<I4s', len(js), b'JSON')); f.write(js)
        f.write(struct.pack('<I4s', len(binary), b'BIN\x00')); f.write(bytes(binary))
    print(f'{path}: {len(data)} -> {total} bytes; clips {[a["name"] for a in doc["animations"]]}; Talking {frames + 1} keys x {len(out)} re-aimed bones over {span:.2f}s')

if __name__ == '__main__':
    main()
