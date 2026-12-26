package com.prts.sillytavern

import android.content.Context
import java.io.File

class PrtsPaths(context: Context) {
    val root = File(context.filesDir, "prts")
    val app = File(root, "app")
    val appVersionFile = File(root, "app.version")
    val data = File(root, "data")
    val config = File(root, "config.yaml")
    val home = File(root, "home")
    val runtime = File(root, "runtime")
    val logRoot = root
    val errorLogDir = File(root, "错误日志")
    val serverLog = File(errorLogDir, "安卓服务运行.log")
    val prevServerLog = File(errorLogDir, "安卓服务运行.old.log")
    val tmp = File(context.cacheDir, "tmp")
    val nodeCompileCache = File(context.cacheDir, "node-compile-cache")

    val nativeDir = File(context.applicationInfo.nativeLibraryDir)
    val nodeBin = File(nativeDir, "libnode.so")
    val preloadScript = File(runtime, "android-preload.cjs")
    val caCert = File(runtime, "cert.pem")
    val opensslConf = File(runtime, "openssl.cnf")
}
