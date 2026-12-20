'use strict';
// Preloaded via `node --require` inside the standalone PRTS-SillyTavern Android APK.
// Termux-built Node.js defaults `shell: true` to `/data/data/com.termux/files/usr/bin/sh`,
// which does not exist in our isolated app sandbox. Redirect shell execution to `/system/bin/sh`.
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const SHELL = '/system/bin/sh';

function patchOptions(options, defaultShell) {
    if (options === null || typeof options !== 'object') {
        return defaultShell ? { shell: SHELL } : options;
    }
    if (options.shell === true || (defaultShell && options.shell === undefined)) {
        return { ...options, shell: SHELL };
    }
    return options;
}

const orig = {};
for (const fn of ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync']) {
    orig[fn] = childProcess[fn];
}

childProcess.exec = function exec(command, options, callback) {
    if (typeof options === 'function') {
        return orig.exec.call(this, command, patchOptions(undefined, true), options);
    }
    return orig.exec.call(this, command, patchOptions(options, true), callback);
};

childProcess.execSync = function execSync(command, options) {
    return orig.execSync.call(this, command, patchOptions(options, true));
};

for (const fn of ['execFile', 'execFileSync', 'spawn', 'spawnSync']) {
    childProcess[fn] = function wrapped(file, ...rest) {
        for (let i = 0; i < rest.length; i++) {
            const arg = rest[i];
            if (arg !== null && typeof arg === 'object' && !Array.isArray(arg)) {
                rest[i] = patchOptions(arg, false);
                break;
            }
        }
        return orig[fn].call(this, file, ...rest);
    };
}

syncBuiltinESMExports();
