import fs from 'node:fs';
import path from 'node:path';

import express from 'express';
import sanitize from 'sanitize-filename';
import _ from 'lodash';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import { tryParse } from '../util.js';

/**
 * Reads a World Info file and returns its contents
 * @param {import('../users.js').UserDirectoryList} directories User directories
 * @param {string} worldInfoName Name of the World Info file
 * @param {boolean} allowDummy If true, returns an empty object if the file doesn't exist
 * @returns {object} World Info file contents
 */
export function readWorldInfoFile(directories, worldInfoName, allowDummy) {
    const dummyObject = allowDummy ? { entries: {} } : null;

    if (!worldInfoName) {
        return dummyObject;
    }

    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        console.error(`World info file ${filename} doesn't exist.`);
        return dummyObject;
    }

    const worldInfoText = fs.readFileSync(pathToWorldInfo, 'utf8');
    const worldInfo = JSON.parse(worldInfoText);
    return worldInfo;
}

export const router = express.Router();

const WORLDINFO_META_CACHE_MAX = 512;
/** @type {Map<string, { size: number, mtimeMs: number, data: { file_id: string, name: string, extensions: object } }>} */
const worldInfoMetaCache = new Map();

async function readWorldInfoMeta(filePath, fileName) {
    const stat = await fs.promises.stat(filePath);
    const mtimeMs = Math.trunc(stat.mtimeMs);
    const cached = worldInfoMetaCache.get(filePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === mtimeMs) {
        return cached.data;
    }

    const fileContents = await fs.promises.readFile(filePath, 'utf8');
    const fileContentsParsed = tryParse(fileContents) || {};
    const fileExtensions = fileContentsParsed?.extensions || {};
    const fileNameWithoutExt = path.parse(fileName).name;
    const fileData = {
        file_id: fileNameWithoutExt,
        name: fileContentsParsed?.name || fileNameWithoutExt,
        extensions: _.isObjectLike(fileExtensions) ? fileExtensions : {},
    };

    if (worldInfoMetaCache.size >= WORLDINFO_META_CACHE_MAX) {
        const oldestKey = worldInfoMetaCache.keys().next().value;
        if (oldestKey !== undefined) worldInfoMetaCache.delete(oldestKey);
    }
    worldInfoMetaCache.set(filePath, { size: stat.size, mtimeMs, data: fileData });
    return fileData;
}

router.post('/list', async (request, response) => {
    try {
        const jsonFiles = (await fs.promises.readdir(request.user.directories.worlds, { withFileTypes: true }))
            .filter((file) => file.isFile() && path.extname(file.name).toLowerCase() === '.json')
            .sort((a, b) => a.name.localeCompare(b.name));

        const results = new Array(jsonFiles.length);
        const concurrency = 8;
        let cursor = 0;

        const worker = async () => {
            while (cursor < jsonFiles.length) {
                const idx = cursor++;
                const file = jsonFiles[idx];
                try {
                    const filePath = path.join(request.user.directories.worlds, file.name);
                    results[idx] = await readWorldInfoMeta(filePath, file.name);
                } catch (err) {
                    console.warn(`Error reading or parsing World Info file ${file.name}:`, err);
                }
            }
        };

        await Promise.all(Array.from({ length: Math.min(concurrency, jsonFiles.length) }, () => worker()));
        return response.send(results.filter(Boolean));
    } catch (err) {
        console.error('Error reading World Info directory:', err);
        return response.sendStatus(500);
    }
});

router.post('/get', async (request, response) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    try {
        const filename = sanitize(`${request.body.name}.json`);
        const pathToWorldInfo = path.join(request.user.directories.worlds, filename);
        let text;
        try {
            text = await fs.promises.readFile(pathToWorldInfo, 'utf8');
        } catch (err) {
            if (err?.code === 'ENOENT') {
                console.error(`World info file ${filename} doesn't exist.`);
                return response.send({ entries: {} });
            }
            throw err;
        }
        return response.send(JSON.parse(text));
    } catch (err) {
        console.error('Error reading World Info file:', err);
        return response.sendStatus(500);
    }
});

router.post('/delete', (request, response) => {
    if (!request.body?.name) {
        return response.sendStatus(400);
    }

    const worldInfoName = request.body.name;
    const filename = sanitize(`${worldInfoName}.json`);
    const pathToWorldInfo = path.join(request.user.directories.worlds, filename);

    if (!fs.existsSync(pathToWorldInfo)) {
        throw new Error(`World info file ${filename} doesn't exist.`);
    }

    fs.unlinkSync(pathToWorldInfo);
    worldInfoMetaCache.delete(pathToWorldInfo);

    return response.sendStatus(200);
});

router.post('/import', (request, response) => {
    if (!request.file) return response.sendStatus(400);

    const filename = `${path.parse(sanitize(request.file.originalname)).name}.json`;

    let fileContents = null;

    if (request.body.convertedData) {
        fileContents = request.body.convertedData;
    } else {
        const pathToUpload = path.join(request.file.destination, request.file.filename);
        fileContents = fs.readFileSync(pathToUpload, 'utf8');
        fs.unlinkSync(pathToUpload);
    }

    try {
        const worldContent = JSON.parse(fileContents);
        if (!('entries' in worldContent)) {
            throw new Error('File must contain a world info entries list');
        }
    } catch (err) {
        return response.status(400).send('Is not a valid world info file');
    }

    const pathToNewFile = path.join(request.user.directories.worlds, filename);
    const worldName = path.parse(pathToNewFile).name;

    if (!worldName) {
        return response.status(400).send('World file must have a name');
    }

    writeFileAtomicSync(pathToNewFile, fileContents);
    return response.send({ name: worldName });
});

router.post('/edit', (request, response) => {
    if (!request.body) {
        return response.sendStatus(400);
    }

    if (!request.body.name) {
        return response.status(400).send('World file must have a name');
    }

    try {
        if (!('entries' in request.body.data)) {
            throw new Error('World info must contain an entries list');
        }
    } catch (err) {
        return response.status(400).send('Is not a valid world info file');
    }

    const filename = sanitize(`${request.body.name}.json`);
    const pathToFile = path.join(request.user.directories.worlds, filename);

    writeFileAtomicSync(pathToFile, JSON.stringify(request.body.data, null, 4));

    return response.send({ ok: true });
});
