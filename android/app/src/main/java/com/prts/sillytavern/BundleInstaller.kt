package com.prts.sillytavern

import android.content.Context
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipInputStream

class BundleInstaller(
    private val context: Context,
    private val paths: PrtsPaths,
) {
    fun ensureInstalled(onProgress: (String, Int) -> Unit) {
        paths.root.mkdirs()
        paths.data.mkdirs()
        paths.home.mkdirs()
        paths.runtime.mkdirs()
        paths.tmp.mkdirs()
        paths.errorLogDir.mkdirs()

        // Only sync small runtime helper files on first install or version upgrade (skip redundant I/O on warm launch)
        val expectedVersion = BuildConfig.ST_BUNDLE_VERSION
        val installedVersion = if (paths.appVersionFile.exists()) paths.appVersionFile.readText().trim() else ""
        val serverJs = File(paths.app, "server.js")

        if (installedVersion == expectedVersion && serverJs.exists() && paths.preloadScript.exists() && paths.caCert.exists()) {
            ensureDefaultConfig()
            onProgress("运行环境已就绪", 100)
            return
        }

        copyAssetDir("runtime", paths.runtime)

        onProgress("首次启动：正在解压 PRTS-SillyTavern 核心文件…", 5)

        val staging = File(paths.root, "app_staging")
        if (staging.exists()) staging.deleteRecursively()
        staging.mkdirs()

        var entryCount = 0
        val estimatedEntries = 18000
        context.assets.open("st-bundle.zip").use { raw ->
            ZipInputStream(BufferedInputStream(raw, 65536)).use { zis ->
                val buffer = ByteArray(65536)
                val canonicalStaging = staging.canonicalPath + File.separator
                while (true) {
                    val entry = zis.nextEntry ?: break
                    val outFile = File(staging, entry.name)
                    if (!outFile.canonicalPath.startsWith(canonicalStaging)) {
                        throw SecurityException("Invalid zip path: ${entry.name}")
                    }
                    if (entry.isDirectory) {
                        outFile.mkdirs()
                    } else {
                        outFile.parentFile?.mkdirs()
                        FileOutputStream(outFile).use { fos ->
                            while (true) {
                                val read = zis.read(buffer)
                                if (read <= 0) break
                                fos.write(buffer, 0, read)
                            }
                        }
                    }
                    zis.closeEntry()
                    entryCount++
                    if (entryCount % 400 == 0) {
                        val pct = (10 + (entryCount * 82 / estimatedEntries)).coerceIn(10, 92)
                        onProgress("正在解压核心组件 ($entryCount 项)…", pct)
                    }
                }
            }
        }

        onProgress("正在切换至新版本核心…", 95)
        val oldApp = File(paths.root, "app_old")
        if (oldApp.exists()) oldApp.deleteRecursively()
        if (paths.app.exists()) {
            paths.app.renameTo(oldApp)
        }
        if (!staging.renameTo(paths.app)) {
            if (oldApp.exists()) oldApp.renameTo(paths.app)
            throw IllegalStateException("无法完成核心目录替换")
        }
        if (oldApp.exists()) oldApp.deleteRecursively()

        ensureDefaultConfig()
        paths.appVersionFile.writeText(expectedVersion)
        onProgress("核心环境准备完成", 100)
    }

    private fun ensureDefaultConfig() {
        if (paths.config.exists()) return
        val bundledConfig = File(paths.app, "config.yaml")
        if (bundledConfig.exists()) {
            bundledConfig.copyTo(paths.config, overwrite = false)
        }
    }

    private fun copyAssetDir(assetDir: String, targetDir: File) {
        val list = context.assets.list(assetDir) ?: return
        targetDir.mkdirs()
        for (name in list) {
            val assetPath = "$assetDir/$name"
            val children = context.assets.list(assetPath)
            val dest = File(targetDir, name)
            if (children != null && children.isNotEmpty()) {
                copyAssetDir(assetPath, dest)
            } else {
                context.assets.open(assetPath).use { input ->
                    FileOutputStream(dest).use { output ->
                        input.copyTo(output)
                    }
                }
            }
        }
    }
}
