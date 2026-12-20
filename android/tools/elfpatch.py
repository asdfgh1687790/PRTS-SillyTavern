#!/usr/bin/env python3
"""Package Termux aarch64 Node.js + all transitive non-system shared libs into Android jniLibs.

Android's PackageManager only extracts native libraries from lib/arm64-v8a/ whose filenames
start with `lib` and end with `.so` (no `.so.1` suffix). This tool:
1. Walks DT_NEEDED dependencies starting from Termux `bin/node`.
2. Resolves each dependency inside Termux's `usr/lib` directory (skipping Android Bionic system libs).
3. Computes collision-free `lib*.so` filenames guaranteed to be <= the original SONAME length.
4. Copies all binaries/libraries to the target jniLibs directory and patches DT_NEEDED & DT_SONAME
   in place inside ELF64 `.dynstr` (padded with NUL bytes).
5. Verifies every non-system DT_NEEDED resolves to a file present in the output directory.
"""
import os
import re
import shutil
import struct
import sys

PT_LOAD = 1
PT_DYNAMIC = 2
DT_NULL = 0
DT_NEEDED = 1
DT_STRTAB = 5
DT_SONAME = 14

ANDROID_SYSTEM_LIBS = {
    'libc.so', 'libm.so', 'libdl.so', 'liblog.so', 'libandroid.so',
    'libOpenSLES.so', 'libGLESv2.so', 'libEGL.so', 'libjnigraphics.so',
    'libmediandk.so', 'libnativewindow.so', 'libsync.so', 'libvulkan.so',
}


def read_elf_dynamic_strings(path):
    data = open(path, 'rb').read()
    if data[:4] != b'\x7fELF' or data[4] != 2 or data[5] != 1:
        raise RuntimeError(f'{path}: not ELF64 little-endian')
    e_phoff, = struct.unpack_from('<Q', data, 0x20)
    e_phentsize, e_phnum = struct.unpack_from('<HH', data, 0x36)

    loads = []
    dyn = None
    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        p_type, _flags, p_offset, p_vaddr, _paddr, p_filesz = struct.unpack_from('<IIQQQQ', data, off)
        if p_type == PT_LOAD:
            loads.append((p_vaddr, p_offset, p_filesz))
        elif p_type == PT_DYNAMIC:
            dyn = (p_offset, p_filesz)
    if dyn is None:
        return [], None

    def v2o(vaddr):
        for va, off, sz in loads:
            if va <= vaddr < va + sz:
                return vaddr - va + off
        raise RuntimeError(f'{path}: unmapped vaddr {vaddr:#x}')

    entries = []
    for off in range(dyn[0], dyn[0] + dyn[1], 16):
        tag, val = struct.unpack_from('<qQ', data, off)
        if tag == DT_NULL:
            break
        entries.append((tag, val))
    strtab = v2o(next(val for tag, val in entries if tag == DT_STRTAB))

    needed = []
    soname = None
    for tag, val in entries:
        if tag in (DT_NEEDED, DT_SONAME):
            start = strtab + val
            end = data.index(0, start)
            name = data[start:end].decode('utf-8')
            if tag == DT_NEEDED:
                needed.append(name)
            else:
                soname = name
    return needed, soname


def patch_elf_in_place(path, renames):
    data = bytearray(open(path, 'rb').read())
    if data[:4] != b'\x7fELF' or data[4] != 2 or data[5] != 1:
        raise RuntimeError(f'{path}: not ELF64 little-endian')
    e_phoff, = struct.unpack_from('<Q', data, 0x20)
    e_phentsize, e_phnum = struct.unpack_from('<HH', data, 0x36)

    loads = []
    dyn = None
    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        p_type, _flags, p_offset, p_vaddr, _paddr, p_filesz = struct.unpack_from('<IIQQQQ', data, off)
        if p_type == PT_LOAD:
            loads.append((p_vaddr, p_offset, p_filesz))
        elif p_type == PT_DYNAMIC:
            dyn = (p_offset, p_filesz)
    if dyn is None:
        return

    def v2o(vaddr):
        for va, off, sz in loads:
            if va <= vaddr < va + sz:
                return vaddr - va + off
        raise RuntimeError(f'{path}: unmapped vaddr {vaddr:#x}')

    entries = []
    for off in range(dyn[0], dyn[0] + dyn[1], 16):
        tag, val = struct.unpack_from('<qQ', data, off)
        if tag == DT_NULL:
            break
        entries.append((tag, val))
    strtab = v2o(next(val for tag, val in entries if tag == DT_STRTAB))

    changed = False
    for tag, val in entries:
        if tag not in (DT_NEEDED, DT_SONAME):
            continue
        start = strtab + val
        end = data.index(0, start)
        name = data[start:end].decode('utf-8')
        new_name = renames.get(name)
        if not new_name or new_name == name:
            continue
        if len(new_name.encode('utf-8')) > len(name.encode('utf-8')):
            raise RuntimeError(f'{path}: replacement {new_name} is longer than {name}')
        raw = new_name.encode('utf-8')
        data[start:end] = raw + b'\x00' * (len(name.encode('utf-8')) - len(raw))
        changed = True
    if changed:
        with open(path, 'wb') as f:
            f.write(data)


def make_android_soname(orig_name, used_names):
    if orig_name.startswith('lib') and orig_name.endswith('.so'):
        return orig_name
    # e.g. libicudata.so.78 -> libicudata78.so (strictly shorter than original)
    m = re.match(r'^(lib.+)\.so\.(.+)$', orig_name)
    if m:
        base, ver = m.group(1), re.sub(r'[^0-9A-Za-z]', '', m.group(2))
        cand = f'{base}{ver}.so'
        if len(cand) <= len(orig_name) and cand not in used_names:
            return cand
        cand = f'{base}.so'
        if len(cand) <= len(orig_name) and cand not in used_names:
            return cand
    # Fallback short hashed name
    for idx in range(100):
        cand = f'libt{idx}.so'
        if len(cand) <= len(orig_name) and cand not in used_names:
            return cand
    raise RuntimeError(f'Cannot produce Android lib name for {orig_name}')


def main():
    if len(sys.argv) != 3:
        raise SystemExit('Usage: elfpatch.py <termux_usr_dir> <out_jnilibs_dir>')
    usr_dir = os.path.abspath(sys.argv[1])
    out_dir = os.path.abspath(sys.argv[2])
    lib_dir = os.path.join(usr_dir, 'lib')
    node_src = os.path.join(usr_dir, 'bin', 'node')
    if not os.path.isfile(node_src):
        raise SystemExit(f'Missing Termux node binary: {node_src}')

    os.makedirs(out_dir, exist_ok=True)

    # BFS over all DT_NEEDED dependencies starting from bin/node
    queue = [('libnode.so', node_src)]
    discovered = {'libnode.so': node_src}
    renames = {}
    used_names = {'libnode.so'}

    while queue:
        logical_name, src_path = queue.pop(0)
        needed, _soname = read_elf_dynamic_strings(src_path)
        for dep in needed:
            if dep in ANDROID_SYSTEM_LIBS:
                continue
            target_name = renames.get(dep)
            if target_name is None:
                target_name = make_android_soname(dep, used_names)
                if target_name != dep:
                    renames[dep] = target_name
                used_names.add(target_name)
            if target_name not in discovered:
                dep_path = os.path.join(lib_dir, dep)
                if not os.path.exists(dep_path):
                    raise SystemExit(f'Missing transitive dependency {dep} (required by {logical_name}) in {lib_dir}')
                real_dep = os.path.realpath(dep_path)
                discovered[target_name] = real_dep
                queue.append((target_name, real_dep))

    print(f'Discovered {len(discovered)} ELF binaries/libraries; {len(renames)} SONAME renames:')
    for k, v in sorted(renames.items()):
        print(f'  {k} -> {v}')

    for out_name, src_path in sorted(discovered.items()):
        dst_path = os.path.join(out_dir, out_name)
        shutil.copy2(src_path, dst_path)
        os.chmod(dst_path, 0o755)
        patch_elf_in_place(dst_path, renames)

    # Verification pass: every non-system DT_NEEDED must exist in out_dir
    out_files = set(os.listdir(out_dir))
    for out_name in sorted(discovered.keys()):
        needed, _ = read_elf_dynamic_strings(os.path.join(out_dir, out_name))
        missing = [d for d in needed if d not in ANDROID_SYSTEM_LIBS and d not in out_files]
        if missing:
            raise SystemExit(f'VERIFICATION FAILED: {out_name} still needs missing libs: {missing}')
    print(f'VERIFIED OK: All {len(discovered)} arm64-v8a libraries resolved cleanly.')


if __name__ == '__main__':
    main()
