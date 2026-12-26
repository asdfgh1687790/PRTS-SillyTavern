#!/usr/bin/env bash
# Prepares all Android APK assets & native libraries on CI (Ubuntu runner):
#   1. Downloads Termux aarch64 Node.js LTS + transitive shared libraries, patches ELF SONAMEs into jniLibs/arm64-v8a/
#   2. Downloads official Robin2API & AutoClaw2API Android arm64 executables (librobin2api.so & libautoclaw2api.so)
#   3. Copies runtime CA certs, openssl.cnf, and android-preload.cjs into assets/runtime/
#   4. Builds clean production PRTS-SillyTavern bundle (with node_modules) into assets/st-bundle.zip
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ANDROID_DIR="$REPO_ROOT/android"
WORK_DIR="$ANDROID_DIR/.build-work"
JNI_DIR="$ANDROID_DIR/app/src/main/jniLibs/arm64-v8a"
ASSETS_DIR="$ANDROID_DIR/app/src/main/assets"
TERMUX_REPO="${TERMUX_REPO:-https://packages-cf.termux.dev/apt/termux-main}"

rm -rf "$WORK_DIR" "$JNI_DIR" "$ASSETS_DIR"
mkdir -p "$WORK_DIR/debs" "$WORK_DIR/termux-root" "$JNI_DIR" "$ASSETS_DIR/runtime"

echo "== [1/4] Fetching Termux aarch64 Node.js LTS + dependencies"
curl -fsSL "$TERMUX_REPO/dists/stable/main/binary-aarch64/Packages" -o "$WORK_DIR/Packages"

python3 - "$WORK_DIR/Packages" nodejs-lts ca-certificates openssl <<'PY' > "$WORK_DIR/debs.tsv"
import re, sys
pk = {}
for blk in open(sys.argv[1], encoding='utf-8', errors='replace').read().split('\n\n'):
    d = {}
    for line in blk.split('\n'):
        if ': ' in line and not line.startswith(' '):
            k, v = line.split(': ', 1)
            d[k] = v
    if 'Package' in d:
        pk[d['Package']] = d

seen = set()
def walk(name):
    if name in seen or name not in pk:
        return
    seen.add(name)
    for dep in re.split(r',\s*', pk[name].get('Depends', '')):
        dep = dep.split(' ')[0].split('|')[0].strip()
        if dep:
            walk(dep)

for root_pkg in sys.argv[2:]:
    walk(root_pkg)

for name in sorted(seen):
    print(name, pk[name]['Filename'], pk[name]['SHA256'], sep='\t')
PY

while IFS=$'\t' read -r pkg relfile sha256; do
    deb_file="$WORK_DIR/debs/$(basename "$relfile")"
    echo "  -> downloading $pkg"
    curl -fsSL "$TERMUX_REPO/$relfile" -o "$deb_file"
    echo "$sha256  $deb_file" | sha256sum -c - >/dev/null
    tmp_ex="$(mktemp -d)"
    ar x "$deb_file" --output "$tmp_ex"
    tar -xf "$tmp_ex"/data.tar.* -C "$WORK_DIR/termux-root"
    rm -rf "$tmp_ex"
done < "$WORK_DIR/debs.tsv"

TERMUX_USR="$WORK_DIR/termux-root/data/data/com.termux/files/usr"
python3 "$ANDROID_DIR/tools/elfpatch.py" "$TERMUX_USR" "$JNI_DIR"

echo "== [2/4] Bundling official Android arm64 Robin2API & AutoClaw2API engines"
mkdir -p "$WORK_DIR/proxies"
ROBIN_APK_URL="https://github.com/VVVVVVVILK/Robin2API/releases/download/v1.2.4/Robin2API-v1.2.4-android-arm64.apk"
AUTOCLAW_APK_URL="https://github.com/VVVVVVVILK/AutoClawProxyAPI/releases/download/v1.4.0/AutoClaw2API-v1.4.0-android-arm64.apk"

if curl -fsSL "$ROBIN_APK_URL" -o "$WORK_DIR/proxies/robin.apk"; then
    unzip -oj "$WORK_DIR/proxies/robin.apk" "lib/arm64-v8a/librobin2api.so" -d "$JNI_DIR"
    chmod 755 "$JNI_DIR/librobin2api.so"
    echo "  -> bundled librobin2api.so ($(du -h "$JNI_DIR/librobin2api.so" | cut -f1))"
fi

if curl -fsSL "$AUTOCLAW_APK_URL" -o "$WORK_DIR/proxies/autoclaw.apk"; then
    unzip -oj "$WORK_DIR/proxies/autoclaw.apk" "lib/arm64-v8a/libautoclaw2api.so" -d "$JNI_DIR"
    chmod 755 "$JNI_DIR/libautoclaw2api.so"
    echo "  -> bundled libautoclaw2api.so ($(du -h "$JNI_DIR/libautoclaw2api.so" | cut -f1))"
fi

echo "== [3/4] Copying Android runtime certs & preload shim"
cp "$TERMUX_USR/etc/tls/cert.pem" "$ASSETS_DIR/runtime/cert.pem"
cp "$TERMUX_USR/etc/tls/openssl.cnf" "$ASSETS_DIR/runtime/openssl.cnf"
cp "$ANDROID_DIR/tools/android-preload.cjs" "$ASSETS_DIR/runtime/android-preload.cjs"

echo "== [4/4] Staging PRTS-SillyTavern app bundle (production node_modules)"
STAGE="$WORK_DIR/st-app"
mkdir -p "$STAGE"

for f in server.js webpack.config.js package.json package-lock.json index.d.ts jsconfig.json recover.js .npmrc LICENSE README.md config.yaml; do
    [ -f "$REPO_ROOT/$f" ] && cp "$REPO_ROOT/$f" "$STAGE/$f"
done

for d in src default plugins public; do
    [ -d "$REPO_ROOT/$d" ] && cp -a "$REPO_ROOT/$d" "$STAGE/$d"
done

# Strip dev/cache/desktop-only folders to slim APK & speed up first-run extraction on mobile storage
rm -rf "$STAGE/public/zwilling" "$STAGE/public/sarkaz" "$STAGE/public/arknights-ita/we-cache"
rm -rf "$STAGE/docs" "$STAGE/tests" "$STAGE/tools"
find "$STAGE" -name "*.map" -delete

# Install clean production dependencies & pre-bake lib.js so Android first-boot skips Webpack compile completely
(
    cd "$STAGE"
    export NODE_ENV=production
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error
    node -e "import('./src/middleware/webpack-serve.js').then(async ({ default: mk }) => { const mw = mk(); await mw.runWebpackCompiler({ forceDist: true }); })" || true
    # Copy prebuilt lib.js to flat dist/_webpack/lib.js for fast seeding regardless of git revision
    PREBUILT_LIB="$(find "$STAGE/dist/_webpack" -type f -name 'lib.js' | head -n 1 || true)"
    if [ -n "$PREBUILT_LIB" ] && [ -f "$PREBUILT_LIB" ]; then
        cp "$PREBUILT_LIB" "$STAGE/dist/_webpack/lib.js"
        find "$STAGE/dist/_webpack" -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} +
        echo "  -> pre-baked dist/_webpack/lib.js ($(du -h "$STAGE/dist/_webpack/lib.js" | cut -f1))"
    fi
)

# Remove unnecessary docs/maps/tests inside node_modules to cut APK size and extraction file count
find "$STAGE/node_modules" -type f \( -name "*.map" -o -name "*.md" -o -name "*.ts" ! -name "*.d.ts" \) -delete 2>/dev/null || true
find "$STAGE/node_modules" -type d \( -name "test" -o -name "tests" -o -name "__tests__" -o -name "docs" -o -name "example" -o -name "examples" \) -prune -exec rm -rf {} + 2>/dev/null || true

(
    cd "$STAGE"
    zip -qr -6 "$ASSETS_DIR/st-bundle.zip" .
)

BUNDLE_VER="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || date +%Y%m%d%H%M)"
echo "v2.3.2-${BUNDLE_VER}" > "$ASSETS_DIR/st-bundle.version"

echo "== Summary =="
ls -lh "$JNI_DIR"
ls -lh "$ASSETS_DIR/st-bundle.zip" "$ASSETS_DIR/st-bundle.version"
rm -rf "$WORK_DIR"
