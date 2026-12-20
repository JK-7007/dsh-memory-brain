"""Build the two v0.1.7 ZIPs from a clean checkout. Python 3.10+, stdlib only."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json
import re

ROOT = Path(__file__).resolve().parents[1]
NAME = 'dsh-memory-brain'
PKG = ROOT / NAME
OUT = ROOT / 'dist'
ORBIT = '''archive-classify archive-commit archive-coverage archive-desktop
archive-desktop-handler archive-desktop-prod archive-desktop-service archive-host-ingest
archive-host-probe archive-ingest archive-partitions archive-private-dispatch
archive-private-recall archive-projection archive-store archive-turn-ingest atlas
backfill capture chat-map consolidate diary digest embed engine event-index evidence
exchange-inbox exchange-round facts heart heart-history heart-self held-recovery-desktop
history-index hydrate inbound knowledge knowledge-private-lookup memory-core model-memory
nightly params people portable projection promise recall-search rollup room scope seed
session-origin store text trace turn-capture viewer warm'''.split()
FILES = {'LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'QQ适配.md', 'package.json',
         'icon.svg', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json',
         'lib/index.js', 'lib/client.js', 'lib/archive-history-ui.js',
         'lib/archive-history-transport.js'} | {f'lib/orbit/{key}.js' for key in ORBIT}
PATCH = 'cordis.patch.yml'


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def sources():
    require(PKG.is_dir() and PKG.resolve() == PKG, 'Use the source tree, not a linked installation')
    files = {}
    for key in sorted(FILES):
        src = PKG / key
        require(src.is_file() and src.resolve() == src and not src.is_symlink(), key)
        text = src.read_text(encoding='utf-8-sig')
        require(text.strip() and '\x00' not in text, key)
        require(not re.search(r'(?:private|group):[0-9]{5,}|[A-Za-z]:[\\/]+Users[\\/]+|gh[pousr]_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,}|sk-[a-zA-Z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----', text), 'Review before sharing: '+key)
        files[key] = text.encode('utf-8')
    meta = json.loads(files['package.json'])
    require(meta.get('name') == NAME and meta.get('version') == '0.1.7' and meta.get('license') == 'MIT', 'Check package identity')
    require('scripts' not in meta and meta['main'] == 'lib/index.js', 'Check entry points')
    require(files['LICENSE'] == (ROOT/'LICENSE').read_text(encoding='utf-8-sig').encode(), 'MIT license mismatch')
    require(b'Copyright (c) 2026 LLL' in files['THIRD_PARTY_NOTICES.md'] and b'Copyright (c) 2026 Vivy33' in files['THIRD_PARTY_NOTICES.md'], 'Missing attribution')
    yaml = [line for line in files[PATCH].decode().splitlines() if line.strip() and not line.lstrip().startswith('#')]
    require(yaml == ['- insert:', '    - id: memory-brain', "      name: 'dsh-memory-brain'"], 'Use the clean, unconfigured patch from the repository')
    require(len(files) == 72, 'Review release allowlist')
    return files


def build(files, mode):
    patch = files[PATCH].rstrip() + f"\n      config:\n        atlasMode: '{mode}'\n".encode()
    if mode == 'dual':
        patch += ("        atlasDesktopName: '桌面助手'\n        atlasQQName: '聊天助手'\n"
                  "        # 只在本地安装副本中填写已经绑定的单个聊天键。\n        atlasChatKey: ''\n").encode()
    payload = {NAME+'/'+k: (patch if k == PATCH else v) for k, v in files.items()}
    buf = BytesIO()
    with ZipFile(buf, 'w') as z:
        for key, data in payload.items():
            info = ZipInfo(key, (2026, 12, 18, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            z.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(buf) as z:
        require(z.testzip() is None and z.namelist() == list(payload), 'ZIP integrity failure')
        require(all(z.read(k) == v for k, v in payload.items()), 'ZIP content mismatch')
    return buf.getvalue()


def main():
    files = sources()
    outputs = {f'{NAME}-0.1.7-{m}.zip': build(files, m) for m in ('desktop','dual')}
    outputs['SHA256SUMS.txt'] = ''.join(sha256(b).hexdigest()+'  '+n+'\n' for n,b in outputs.items()).encode()
    require(not OUT.is_symlink() and OUT.resolve() == OUT, 'Refusing linked output directory')
    OUT.mkdir(exist_ok=True)
    for name, data in outputs.items():
        dest = OUT / name
        require(not dest.is_symlink() and dest.resolve() == dest, name)
        if dest.exists():
            require(dest.is_file() and dest.read_bytes() == data, 'Existing output differs; preserve it and use a fresh checkout: '+name)
        else:
            with dest.open('xb') as f:
                f.write(data)
        print(name, len(data), 'bytes')
    print(outputs['SHA256SUMS.txt'].decode(), end='')


if __name__ == '__main__':
    main()
