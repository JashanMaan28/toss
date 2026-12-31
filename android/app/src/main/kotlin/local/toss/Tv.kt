package local.toss

import android.content.Context
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext

class InstallException(reply: String) : Exception(reply) {
    val code = Regex("(INSTALL|DELETE)_[A-Z0-9_]+").find(reply)?.value ?: "UNKNOWN"
}

private fun String.check() { if ("Success" !in this) throw InstallException(this) }

data class TvDetails(val model: String, val sdk: Int, val abis: List<String>)
data class TvApp(val id: String, val path: String, val info: AppInfo? = null) {
    val name get() = info?.label ?: id
}

sealed interface Step {
    data class Sending(val sent: Long, val total: Long) : Step
    data object Finishing : Step
}

/** Commands for one connected TV. */
class Tv(val adb: AdbConnection) {
    suspend fun details(): TvDetails {
        val lines = adb.run("getprop ro.product.model; getprop ro.build.version.sdk; getprop ro.product.cpu.abilist").lines()
        val sdk = lines.getOrNull(1)?.toIntOrNull() ?: throw AdbException(AdbException.Reason.Disconnected)
        return TvDetails(lines[0], sdk, lines.getOrElse(2) { "" }.split(","))
    }

    suspend fun apps(): List<TvApp> {
        // Vendors ship theme overlays as packages. They aren't apps, so leave them out.
        val overlays = adb.run("cmd overlay list").split(Regex("\\s+")).toSet()
        return adb.run("pm list packages -3 -f").lines().mapNotNull { line ->
            val (path, id) = Regex("package:(.+)=([^=]+)").matchEntire(line)?.destructured ?: return@mapNotNull null
            if (isPackageName(id) && id !in overlays) TvApp(id, path) else null
        }
    }

    /** Reads name and artwork straight from the TV, fetching only the few parts of the file it needs. */
    suspend fun info(context: Context, app: TvApp): AppInfo {
        if ('\'' in app.path) throw PackageException(PackageException.Reason.Unreadable)
        val file = "'${app.path}'"
        // Fire OS 5 has no `stat`. Its `ls -l` prints mode, owner, group, size.
        val size = adb.run("stat -c %s $file").toLongOrNull()
            ?: adb.run("ls -l $file").split(Regex("\\s+")).getOrNull(3)?.toLongOrNull()
            ?: throw PackageException(PackageException.Reason.Unreadable)
        val local = File(context.cacheDir, "tv-${System.nanoTime()}.apk")
        return try {
            readRemoteInfo(context, local, size) { offset, count ->
                val first = offset / 4096
                val last = (offset + count - 1) / 4096
                val data = adb.output("dd if=$file bs=4096 skip=$first count=${last - first + 1} 2>/dev/null", longest = maxOf(8L shl 20, (last - first + 1) * 8192))
                val start = (offset - first * 4096).toInt()
                if (data.size < start + count) throw IOException("Cut short")
                data.copyOfRange(start, start + count)
            }
        } finally { withContext(NonCancellable + Dispatchers.IO) { local.delete() } }
    }

    suspend fun open(id: String) {
        require(isPackageName(id))
        adb.run("input keyevent KEYCODE_WAKEUP")
        for (category in listOf("LEANBACK_LAUNCHER", "LAUNCHER")) {
            val found = adb.run("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.$category $id")
            val activity = found.lines().last()
            if (!Regex("[A-Za-z0-9_.]+/[A-Za-z0-9_.$]+").matches(activity)) continue
            if ("Error" !in adb.run("am start -n '$activity'")) return
        }
        // Fire OS 5 can't resolve activities by command, but `monkey` launches the app's main one.
        val reply = adb.run("monkey -p $id -c android.intent.category.LAUNCHER 1")
        if ("Events injected: 1" !in reply) throw InstallException(reply)
    }

    suspend fun remove(id: String) {
        require(isPackageName(id))
        adb.run("pm uninstall $id", 60_000).check()
    }

    suspend fun install(app: OpenPackage, sdk: Int, onStep: (Step) -> Unit) {
        val pm = if (sdk >= 24) "cmd package" else "pm"
        val apkSize = app.parts.sumOf { it.file.length() }
        val total = apkSize + app.dataFiles.sumOf { it.length() }
        var sent = 0L
        val progress = { count: Int -> sent += count; onStep(Step.Sending(sent, total)) }
        progress(0)

        val created = adb.run("$pm install-create -r -t -S $apkSize")
        val session = Regex("\\[(\\d+)]").find(created)?.groupValues?.get(1) ?: throw InstallException(created)
        try {
            app.parts.forEachIndexed { index, part ->
                part.file.inputStream().use { adb.feed(it, "$pm install-write -S ${part.file.length()} $session $index.apk -", progress) }.check()
            }
            if (app.dataFiles.isEmpty()) onStep(Step.Finishing)
            // The TV may ask for confirmation here, so allow plenty of time.
            adb.run("$pm install-commit $session", 300_000).check()
        } catch (error: Exception) {
            withContext(NonCancellable) { runCatching { adb.run("$pm install-abandon $session", 5000) } }
            throw error
        }
        if (app.dataFiles.isEmpty()) return
        val folder = "/sdcard/Android/obb/${app.info.id}"
        adb.run("mkdir -p $folder")
        for (file in app.dataFiles) {
            val reply = file.inputStream().use { adb.feed(it, "head -c ${file.length()} > '$folder/${file.name}' && echo Success", progress) }
            if ("Success" !in reply) throw InstallException("INSTALL_DATA_FILES")
        }
        onStep(Step.Finishing)
    }
}
