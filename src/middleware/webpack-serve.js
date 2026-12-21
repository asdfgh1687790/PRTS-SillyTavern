import fs from 'node:fs';
import path from 'node:path';
import webpack from 'webpack';
import getPublicLibConfig from '../../webpack.config.js';

export default function getWebpackServeMiddleware() {
    let cachedOutputPath = null;
    let cachedOutputFile = null;

    function resolveOutput() {
        if (!cachedOutputPath || !cachedOutputFile) {
            const publicLibConfig = getPublicLibConfig();
            cachedOutputPath = publicLibConfig.output?.path;
            cachedOutputFile = publicLibConfig.output?.filename;
        }
        return { outputPath: cachedOutputPath, outputFile: cachedOutputFile };
    }

    /**
     * A very spartan recreation of webpack-dev-middleware.
     * @param {import('express').Request} req Request object.
     * @param {import('express').Response} res Response object.
     * @param {import('express').NextFunction} next Next function.
     * @type {import('express').RequestHandler}
     */
    function devMiddleware(req, res, next) {
        if (req.method === 'GET' && req.path === '/lib.js') {
            const { outputPath, outputFile } = resolveOutput();
            if (outputPath && outputFile) {
                res.setHeader('Cache-Control', 'public, max-age=86400');
                return res.sendFile(outputFile, { root: outputPath });
            }
        }

        next();
    }

    /**
     * Wait until Webpack is done compiling.
     * Fast path: skip invoking Webpack on startup if the cache-versioned output lib.js already exists and is newer than public/lib.js & package.json.
     * @param {object} param Parameters.
     * @param {boolean} [param.forceDist=false] Whether to force the use the /dist folder.
     * @param {boolean} [param.pruneCache=false] Whether to prune old cache directories before compiling.
     * @returns {Promise<void>}
     */
    devMiddleware.runWebpackCompiler = ({ forceDist = false, pruneCache = false } = {}) => {
        const publicLibConfig = getPublicLibConfig({ forceDist, pruneCache });
        const outDir = publicLibConfig.output?.path;
        const outFile = publicLibConfig.output?.filename;
        cachedOutputPath = outDir;
        cachedOutputFile = outFile;

        if (outDir && outFile) {
            const builtPath = path.join(outDir, outFile);
            const entryPath = typeof publicLibConfig.entry === 'string' ? publicLibConfig.entry : null;
            try {
                // On Android or prebuilt distributions, seed from dist/_webpack if present to avoid running Webpack on mobile CPUs
                if (!fs.existsSync(builtPath) && !forceDist) {
                    const prebuiltPath = path.resolve(process.cwd(), 'dist', '_webpack', outFile);
                    if (fs.existsSync(prebuiltPath) && fs.statSync(prebuiltPath).size > 50000) {
                        fs.mkdirSync(outDir, { recursive: true });
                        fs.copyFileSync(prebuiltPath, builtPath);
                        console.log(`Seeded prebuilt frontend library (${outFile}), skipping Webpack compile.`);
                        return Promise.resolve();
                    }
                }
                if (fs.existsSync(builtPath)) {
                    const builtStat = fs.statSync(builtPath);
                    const entryStat = entryPath && fs.existsSync(entryPath) ? fs.statSync(entryPath) : null;
                    if (builtStat.size > 50000 && (!entryStat || builtStat.mtimeMs >= entryStat.mtimeMs)) {
                        console.log(`Frontend libraries up-to-date (cached ${outFile}), skipping Webpack compile.`);
                        return Promise.resolve();
                    }
                }
            } catch {
                // fall through to normal webpack compile
            }
        }

        console.log();
        console.log('Compiling frontend libraries...');

        const compiler = webpack(publicLibConfig);

        return new Promise((resolve) => {
            compiler.run((_error, stats) => {
                const output = stats?.toString(publicLibConfig.stats);
                if (output) {
                    console.log(output);
                    console.log();
                }
                compiler.close(() => {
                    resolve();
                });
            });
        });
    };

    return devMiddleware;
}
