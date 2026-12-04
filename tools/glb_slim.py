"""Slim a character GLB for the web without touching its look or rig.
  python3 tools/glb_slim.py IN.glb OUT.glb [--rename-clip OLD=NEW ...]
- Drops morph targets (facial blend shapes) the headquarters never plays, plus mesh weights.
- Keeps every mesh, material, texture, skin and animation; repacks the binary chunk with
  only the buffer views still referenced (4-byte aligned).
- Optional: rename animation clips (e.g. the Avaturn idle to "Idle").
"""
import json, struct, sys

def main():
    src, dst, *rest = sys.argv[1:]
    renames = dict(r.split('=', 1) for r in rest[1::2]) if rest and rest[0] == '--rename-clip' else {}
    for i, a in enumerate(rest):
        if a == '--rename-clip' and i + 1 < len(rest):
            k, v = rest[i + 1].split('=', 1); renames[k] = v
    data = open(src, 'rb').read()
    magic, version, _ = struct.unpack_from('<4sII', data)
    assert magic == b'glTF' and version == 2, 'not a glTF 2 binary'
    jlen = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + jlen])
    bin_off = 20 + jlen + 8
    blen = struct.unpack_from('<I', data, 20 + jlen)[0]
    binary = data[bin_off:bin_off + blen]

    for m in doc.get('meshes', []):
        m.pop('weights', None)
        (m.get('extras') or {}).pop('targetNames', None)
        for p in m['primitives']:
            p.pop('targets', None)
    for a in doc.get('animations', []):
        a['channels'] = [c for c in a['channels'] if c['target'].get('path') != 'weights']
        if a.get('name') in renames: a['name'] = renames[a['name']]

    # Which accessors / buffer views are still used.
    used_acc = set()
    for m in doc.get('meshes', []):
        for p in m['primitives']:
            used_acc.update(p['attributes'].values())
            if 'indices' in p: used_acc.add(p['indices'])
    for s in doc.get('skins', []):
        if 'inverseBindMatrices' in s: used_acc.add(s['inverseBindMatrices'])
    for a in doc.get('animations', []):
        used = {c['sampler'] for c in a['channels']}
        a['samplers'] = [s for i, s in enumerate(a['samplers']) if i in used]
        remap = {old: new for new, old in enumerate(sorted(used))}
        for c in a['channels']: c['sampler'] = remap[c['sampler']]
        for s in a['samplers']: used_acc.update([s['input'], s['output']])
    acc_map = {old: new for new, old in enumerate(sorted(used_acc))}
    accessors = [doc['accessors'][i] for i in sorted(used_acc)]
    used_bv = {a['bufferView'] for a in accessors if 'bufferView' in a} | {im['bufferView'] for im in doc.get('images', []) if 'bufferView' in im}
    bv_map, views, out = {}, [], bytearray()
    for old in sorted(used_bv):
        v = dict(doc['bufferViews'][old]); chunk = binary[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
        while len(out) % 4: out.append(0)
        v['byteOffset'] = len(out); v['buffer'] = 0; out += chunk
        bv_map[old] = len(views); views.append(v)
    while len(out) % 4: out.append(0)
    for a in accessors:
        if 'bufferView' in a: a['bufferView'] = bv_map[a['bufferView']]
    for im in doc.get('images', []):
        if 'bufferView' in im: im['bufferView'] = bv_map[im['bufferView']]
    for m in doc.get('meshes', []):
        for p in m['primitives']:
            p['attributes'] = {k: acc_map[v] for k, v in p['attributes'].items()}
            if 'indices' in p: p['indices'] = acc_map[p['indices']]
    for s in doc.get('skins', []):
        if 'inverseBindMatrices' in s: s['inverseBindMatrices'] = acc_map[s['inverseBindMatrices']]
    for a in doc.get('animations', []):
        for s in a['samplers']: s['input'] = acc_map[s['input']]; s['output'] = acc_map[s['output']]
    doc['accessors'], doc['bufferViews'] = accessors, views
    doc['buffers'] = [{'byteLength': len(out)}]

    js = json.dumps(doc, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(out)
    with open(dst, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, total))
        f.write(struct.pack('<I4s', len(js), b'JSON')); f.write(js)
        f.write(struct.pack('<I4s', len(out), b'BIN\x00')); f.write(out)
    print(f'{src} {len(data)} -> {dst} {total} bytes; meshes {len(doc["meshes"])}, joints {len(doc["skins"][0]["joints"]) if doc.get("skins") else 0}, clips {[a["name"] for a in doc.get("animations", [])]}')

if __name__ == '__main__':
    main()
