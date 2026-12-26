package com.prts.sillytavern

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

object ServerController {
    sealed interface State {
        data object Stopped : State
        data class Preparing(val message: String, val progress: Int) : State
        data object Starting : State
        data class Running(val url: String, val runId: Int) : State
        data class Failed(val message: String) : State
    }

    private const val TAG = "PRTS-ST"
    const val DEFAULT_PORT = 8000

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO + CoroutineExceptionHandler { _, t ->
            Log.e(TAG, "Background coroutine error", t)
        }
    )

    private val _state = MutableStateFlow<State>(State.Stopped)
    val state: StateFlow<State> = _state.asStateFlow()

    private val recentLogs = ArrayDeque<String>()
    @Volatile private var process: Process? = null
    @Volatile private var stopRequested = false
    private var runCounter = 0
    private var job: Job? = null

    val isActive: Boolean get() = job?.isActive == true

    @Synchronized
    fun recentLogText(maxLines: Int = 80): String = recentLogs.takeLast(maxLines).joinToString("\n")

    @Synchronized
    private fun appendLogLine(line: String) {
        if (recentLogs.size >= 400) recentLogs.removeFirst()
        recentLogs.addLast(line)
    }

    @Synchronized
    fun start(context: Context) {
        if (job?.isActive == true) return
        val app = context.applicationContext
        stopRequested = false
        job = scope.launch { runLoop(app) }
    }

    suspend fun stop() {
        stopRequested = true
        val p = process
        if (p != null) {
            withContext(Dispatchers.IO) {
                try {
                    p.destroy()
                    val deadline = System.currentTimeMillis() + 4500
                    while (p.isAliveCompat() && System.currentTimeMillis() < deadline) {
                        Thread.sleep(100)
                    }
                    if (p.isAliveCompat()) p.destroyForcibly()
                } catch (_: Throwable) {
                }
            }
        }
        job?.join()
        _state.value = State.Stopped
    }

    fun stopAsync() {
        scope.launch { stop() }
    }

    private suspend fun runLoop(context: Context) {
        val paths = PrtsPaths(context)
        try {
            _state.value = State.Preparing("正在校验 PRTS-SillyTavern 运行环境…", 2)
            BundleInstaller(context, paths).ensureInstalled { msg, pct ->
                _state.value = State.Preparing(msg, pct)
            }

            if (!paths.nodeBin.exists()) {
                _state.value = State.Failed("缺少内置 Node.js 核心库 (${paths.nodeBin.absolutePath})，请确认安装了 arm64-v8a 版本 APK。")
                return
            }

            val port = findAvailablePort(DEFAULT_PORT)
            if (port == null) {
                _state.value = State.Failed("本地端口 8000-8010 均被占用，请先关闭其他酒馆或 Termux 进程。")
                return
            }

            val crashes = ArrayDeque<Long>()
            while (!stopRequested) {
                _state.value = State.Starting
                rotateLog(paths)

                val startedAt = System.currentTimeMillis()
                val proc = buildNodeProcess(context, paths, port).start()
                process = proc
                val pumpJob = scope.launch { pumpOutput(proc, paths.serverLog) }

                val url = "http://127.0.0.1:$port/"
                val probeUrl = "http://127.0.0.1:$port/csrf-token"
                var becameReady = false
                while (proc.isAliveCompat() && !stopRequested) {
                    if (probeHttp(probeUrl)) {
                        becameReady = true
                        _state.value = State.Running(url, ++runCounter)
                        break
                    }
                    delay(180)
                }

                val code = withContext(Dispatchers.IO) { proc.waitFor() }
                pumpJob.join()
                process = null

                if (stopRequested) {
                    _state.value = State.Stopped
                    return
                }

                // Exit code 42 signals an intentional in-app hot-update restart (do not log or count as crash)
                if (code == 42) {
                    appendLogLine("[PRTS-Android] Hot-update restart requested (exit code 42); restarting Node...")
                    _state.value = State.Preparing("正在应用热更新并平滑重启引擎…", 75)
                    delay(350)
                    continue
                }

                val now = System.currentTimeMillis()
                crashes.addLast(now)
                while (crashes.isNotEmpty() && now - crashes.first() > 10 * 60_000L) crashes.removeFirst()

                val reason = if (code == 137) "内存不足被系统回收 (SIGKILL)" else "退出码 $code"
                appendCrashLog(paths, "PRTS-SillyTavern 后台服务异常退出：$reason")

                if (becameReady && now - startedAt >= 15_000L && crashes.size <= 3) {
                    _state.value = State.Preparing("服务中断 ($reason)，正在自动重启…", 50)
                    delay(1200)
                    continue
                }
                _state.value = State.Failed("服务启动失败 ($reason)。\n\n最近日志：\n${recentLogText(18)}")
                return
            }
        } catch (t: Throwable) {
            Log.e(TAG, "Server failed", t)
            appendLogLine("[PRTS-Android] ${t.javaClass.simpleName}: ${t.message}")
            appendCrashLog(paths, "安卓宿主异常: ${t.stackTraceToString()}")
            process?.destroy()
            process = null
            _state.value = State.Failed("启动异常：${t.message ?: t.javaClass.simpleName}")
        }
    }

    private fun resolveAndroidHeapMb(context: Context): Int {
        return try {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (am != null) {
                val info = ActivityManager.MemoryInfo()
                am.getMemoryInfo(info)
                val totalGb = info.totalMem.toDouble() / (1024.0 * 1024.0 * 1024.0)
                when {
                    am.isLowRamDevice || totalGb <= 4.5 -> 384
                    totalGb <= 8.5 -> 512
                    else -> 768
                }
            } else {
                512
            }
        } catch (_: Throwable) {
            512
        }
    }

    private fun buildNodeProcess(context: Context, paths: PrtsPaths, port: Int): ProcessBuilder {
        // Dynamic V8 heap cap by device RAM (<=4GB: 384MB, 6-8GB: 512MB, >=12GB: 768MB)
        val heapMb = resolveAndroidHeapMb(context)
        paths.nodeCompileCache.mkdirs()
        appendLogLine("[PRTS-Android] Selected Node V8 heap cap: ${heapMb}MB (compile cache enabled)")
        val cmd = listOf(
            paths.nodeBin.absolutePath,
            "--max-old-space-size=$heapMb",
            "--require", paths.preloadScript.absolutePath,
            "server.js",
            "--configPath", paths.config.absolutePath,
            "--dataRoot", paths.data.absolutePath,
            "--port", port.toString(),
            "--listen", "false",
            "--browserLaunchEnabled", "false",
            "--heartbeatInterval", "0",
        )

        val pb = ProcessBuilder(cmd).directory(paths.app).redirectErrorStream(true)
        val env = pb.environment()
        env["HOME"] = paths.home.absolutePath
        env["TMPDIR"] = paths.tmp.absolutePath
        env["LD_LIBRARY_PATH"] = paths.nativeDir.absolutePath
        env["PATH"] = "${paths.nativeDir.absolutePath}:/system/bin:/system/xbin"
        env["OPENSSL_CONF"] = paths.opensslConf.absolutePath
        env["SSL_CERT_FILE"] = paths.caCert.absolutePath
        env["NODE_EXTRA_CA_CERTS"] = paths.caCert.absolutePath
        // Node 24 native V8 bytecode cache cuts repeat Android cold-start latency noticeably
        env["NODE_COMPILE_CACHE"] = paths.nodeCompileCache.absolutePath
        env["NODE_ENV"] = "production"
        env["FORCE_COLOR"] = "0"
        env["PRTS_HOT_RESTART_SUPPORTED"] = "1"
        env["PRTS_ANDROID"] = "1"
        env["PRTS_NATIVE_DIR"] = paths.nativeDir.absolutePath
        env["PRTS_DATA_ROOT"] = paths.data.absolutePath
        env["PRTS_LOG_ROOT"] = paths.logRoot.absolutePath
        return pb
    }

    private fun pumpOutput(proc: Process, logFile: File) {
        logFile.parentFile?.mkdirs()
        logFile.bufferedWriter(Charsets.UTF_8, 16384).use { writer ->
            var pendingLines = 0
            var lastFlushMs = System.currentTimeMillis()
            try {
                proc.inputStream.bufferedReader().useLines { lines ->
                    for (raw in lines) {
                        val line = ANSI_REGEX.replace(raw, "")
                        appendLogLine(line)
                        writer.write(line)
                        writer.newLine()
                        pendingLines++
                        val now = System.currentTimeMillis()
                        if (pendingLines >= 16 || now - lastFlushMs >= 500L) {
                            writer.flush()
                            pendingLines = 0
                            lastFlushMs = now
                        }
                    }
                }
            } catch (_: IOException) {
            } finally {
                try { writer.flush() } catch (_: Throwable) {}
            }
        }
    }

    private fun rotateLog(paths: PrtsPaths) {
        paths.errorLogDir.mkdirs()
        if (paths.serverLog.exists()) {
            paths.prevServerLog.delete()
            paths.serverLog.renameTo(paths.prevServerLog)
        }
    }

    private fun appendCrashLog(paths: PrtsPaths, msg: String) {
        try {
            paths.errorLogDir.mkdirs()
            val ts = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date())
            File(paths.errorLogDir, "安卓启动异常.log").appendText(
                "[$ts] $msg\n${recentLogText(30)}\n------------------------------------------------------------\n"
            )
        } catch (_: Throwable) {
        }
    }

    private fun findAvailablePort(preferred: Int): Int? {
        for (p in preferred..(preferred + 10)) {
            val ok = try {
                ServerSocket().use { s ->
                    s.reuseAddress = true
                    s.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), p))
                }
                true
            } catch (_: Exception) {
                false
            }
            if (ok) return p
        }
        return null
    }

    private fun probeHttp(url: String): Boolean = try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 600
        conn.readTimeout = 1000
        conn.requestMethod = "GET"
        conn.useCaches = false
        conn.setRequestProperty("Connection", "close")
        val code = conn.responseCode
        conn.disconnect()
        code in 200..499
    } catch (_: Exception) {
        false
    }

    private fun Process.isAliveCompat(): Boolean = try {
        exitValue()
        false
    } catch (_: IllegalThreadStateException) {
        true
    }

    private val ANSI_REGEX = Regex("\u001B(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^\u0007\u001B]*(?:\u0007|\u001B\\\\))")
}
