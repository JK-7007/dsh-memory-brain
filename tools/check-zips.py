"""Isolated ZIP checks. The Node 24.22.3 permission lane is a deliberate fsync failure test."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
from zipfile import ZipFile
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

BASE = Path(__file__).resolve().parent
DIST = BASE.parent / 'dist'
CHECK = BASE / 'check-zip-host.mjs'
PKG = 'dsh-memory-brain'
PINS = {}


def require(ok, label):
    if not ok:
        raise RuntimeError(label)


def read_local(path):
    require(path.is_file() and path.resolve(strict=True) == path and not path.is_symlink(), path.name)
    return path.read_bytes()


def stage(mode, root):
    blob = read_local(DIST / f'{PKG}-0.1.9-{mode}.zip')
    require(sha256(blob).hexdigest() == PINS[mode], 'archive changed: '+mode)
    with ZipFile(BytesIO(blob)) as z:
        names = z.namelist()
        require(len(set(k.casefold() for k in names)) == len(names) == 78, 'inventory')
        for name in names:
            key = PurePosixPath(name)
            require(not key.is_absolute() and key.parts[0] == PKG and '..' not in key.parts
                    and not any(c in name for c in ':\\') and name == key.as_posix(), 'bad path')
            out = root.joinpath(*key.parts)
            require(out.resolve() == out and out.is_relative_to(root), 'unexpected extraction root')
            out.parent.mkdir(exist_ok=True, parents=True)
            with out.open('xb') as dst:
                dst.write(z.read(name))
            require(read_local(out) == z.read(name), name)
    with (root / CHECK.name).open('xb') as dst:
        dst.write(read_local(CHECK))
    # Only use the exact scalar configuration emitted by the pinned builder. Not a YAML loader.
    patch = read_local(root / PKG / 'cordis.patch.yml').decode('utf-8')
    active = [line for line in patch.splitlines() if line.strip() and not line.lstrip().startswith('#')]
    require(active[:4] == ['- insert:', '    - id: memory-brain', "      name: 'dsh-memory-brain'", '      config:'], 'patch')
    cfg = {}
    for line in active[4:]:
        m = re.fullmatch(r"        (atlas[A-Za-z]+): '([^']*)'", line)
        require(m and m[1] not in cfg, 'unknown patch format')
        cfg[m[1]] = m[2]
    expected = {'atlasMode': mode}
    if mode == 'dual':
        expected.update(atlasDesktopName='桌面助手', atlasQQName='聊天助手', atlasChatKey='')
    require(cfg == expected, 'mode or binding')
    return cfg


def check(node, mode):
    root = Path(tempfile.mkdtemp(prefix='verify-zip-', dir=BASE))
    ident = root.stat()
    require(root.resolve(strict=True) == root and root.parent == BASE, 'temporary root')
    try:
        cfg = stage(mode, root)
        results = []
        # Normal standalone Node runs the pinned unpacked package with a fresh DSH data tree.
        # The separate negative test has an independent empty home, never reused for normal runs.
        for phase in ('seed', 'restart', 'reopen', 'sync-denied'):
            negative = phase == 'sync-denied'
            home = root / ('fsync-negative' if negative else 'synthetic')
            env = {k: os.environ[k] for k in ('SystemRoot', 'WINDIR', 'LANG') if k in os.environ}
            env.update(DSH_HOME=str(home), DSH_PROFILE_DIR=str(home / 'profile'),
                       DSH_ROOM_DIR=str(home / 'room'), QQ_BRIDGE_ROOT=str(home / 'bridge'),
                       TZ='Asia/Shanghai', TMP=str(home), TEMP=str(home))
            if phase in ('seed', 'sync-denied'):
                home.mkdir()
                for key in ('DSH_PROFILE_DIR', 'DSH_ROOM_DIR', 'QQ_BRIDGE_ROOT'):
                    Path(env[key]).mkdir()
            require(home.resolve(strict=True) == home, 'home moved')
            flags = ['--permission', '--allow-fs-read='+str(root), '--allow-fs-write='+str(home)] if negative else []
            p = subprocess.run([node, *flags, str(root / CHECK.name), phase,
                                json.dumps(cfg, ensure_ascii=False)], cwd=root, env=env,
                               stdin=subprocess.DEVNULL, capture_output=True, timeout=45)
            if p.returncode:
                sys.stderr.buffer.write(p.stderr[-4000:])
                raise RuntimeError(f'{mode} {phase} exit {p.returncode}')
            item = json.loads(p.stdout.decode('utf-8').strip().splitlines()[-1])
            require(item['phase'] == phase and item['mode'] == mode and item['passed'] is True, 'missing receipt')
            results.append(item)
        with ZipFile(BytesIO(read_local(DIST / f'{PKG}-0.1.9-{mode}.zip'))) as z:
            require(all(read_local(root / name) == z.read(name) for name in z.namelist()), 'program modified')
        return {'mode': mode, 'sha256': PINS[mode], 'files': 78, 'processes': results}
    finally:
        require(root.parent == BASE and re.fullmatch(r'verify-zip-[a-z0-9_]{8}', root.name)
                and root.resolve(strict=True) == root and not root.is_symlink()
                and os.path.samestat(root.stat(), ident), 'preserve unexpected directory')
        shutil.rmtree(root)
        require(not root.exists(), 'cleanup')


if __name__ == '__main__':
    # Verify against a second in-memory build of this checkout, not a
    # self-asserted checksum in the distribution or a previous release.
    from package import build, sources
    clean = sources()
    PINS = {mode: sha256(build(clean, mode)).hexdigest() for mode in ('desktop', 'dual')}
    require(read_local(DIST / 'SHA256SUMS.txt').decode().splitlines() ==
            [f'{digest}  {PKG}-0.1.9-{mode}.zip' for mode, digest in PINS.items()], 'checksum list mismatch')
    node = shutil.which('node')
    require(node and not Path(node).name.lower().startswith('electron'), 'use standalone node')
    result = [check(node, mode) for mode in PINS]
    print(json.dumps({'kind': 'zip-isolated-registries', 'checks': result, 'installed': False,
                      'syntheticData': True, 'liveUI': False, 'realQQ': False, 'temporaryRootsRemoved': True}, indent=2))
