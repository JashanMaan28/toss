package local.toss

import android.annotation.SuppressLint
import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.os.Build
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.IntentCompat
import androidx.core.content.edit
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64 as PlainBase64
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext

const val HOME = "https://github.com/JashanMaan28/toss"

/** A published version, from a list signed with a key that never leaves the computer releases are made on. */
class Release(val version: String, val file: String, val size: Long, val sha256: String) {
    companion object {
        const val KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA=="

        /** Returns nothing unless the list is signed. */
        fun read(list: ByteArray, signature: ByteArray, key: String = KEY): Release? = runCatching {
            val signer = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(PlainBase64.getDecoder().decode(key)))
            val isSigned = Signature.getInstance("SHA256withECDSA").run { initVerify(signer); update(list); verify(signature) }
            if (!isSigned) return null
            val text = list.decodeToString()
            // The list is ours and flat, so this needn't be a full parser.
            val version = Regex("\"version\":\"(\\d+\\.\\d+\\.\\d+)\"").find(text)!!.groupValues[1]
            val (file, size, sum) = Regex("\"android\":\\{\"file\":\"([A-Za-z0-9][A-Za-z0-9.-]*)\",\"size\":(\\d{1,12}),\"sha256\":\"([0-9a-f]{64})\"\\}").find(text)!!.destructured
            Release(version, file, size.toLong(), sum)
        }.getOrNull()

        fun isNewer(version: String, than: String): Boolean {
            val (a, b) = listOf(version, than).map { text -> if (Regex("\\d+\\.\\d+\\.\\d+").matches(text)) text.split('.').map(String::toInt) else return false }
            val i = a.indices.firstOrNull { a[it] != b[it] } ?: return false
            return a[i] > b[i]
        }
    }
}

/** Keeps Toss up to date. New versions download quietly and go in once nobody's looking. */
class Updates(private val app: Application, private val scope: CoroutineScope, private val store: SharedPreferences) {
    enum class State { Idle, Checking, Downloading, Current, Ready, Failed }

    var state by mutableStateOf(State.Idle); private set
    var ready by mutableStateOf<String?>(null); private set
    var isAutomatic by mutableStateOf(!store.getBoolean("manualUpdates", false)); private set
    val version = app.packageManager.getPackageInfo(app.packageName, 0).versionName ?: "0.0.0"

    private val server = "$HOME/releases"
    private val folder = File(app.noBackupFilesDir, "update")
    private var work: Job? = null
    private var lastCheck = 0L
    private var staged: File? = null
    /** Test builds have another name, so a release can't replace them. */
    private val canUpdate = !app.packageName.endsWith(".debug")

    init { shared = this }

    fun automatic(isOn: Boolean) {
        isAutomatic = isOn
        store.edit { putBoolean("manualUpdates", !isOn) }
        if (isOn) check()
    }

    fun checkNowAndThen() {
        if (isAutomatic && (lastCheck == 0L || SystemClock.elapsedRealtime() - lastCheck > 6 * 3_600_000)) check()
    }

    fun check() {
        if (!canUpdate || work?.isActive == true || ready != null) return
        lastCheck = SystemClock.elapsedRealtime()
        work = scope.launch {
            state = State.Checking
            state = try { fetch() } catch (_: IOException) { State.Failed }
        }
    }

    private suspend fun fetch(): State {
        val release = runInterruptible(Dispatchers.IO) { Release.read(small("latest/download/update.json"), small("latest/download/update.json.sig")) }
            ?: throw IOException("untrusted")
        val file = File(folder, "${release.version}.apk")
        withContext(Dispatchers.IO) { folder.listFiles()?.forEach { if (it != file) it.delete() } }
        if (!Release.isNewer(release.version, version)) return State.Current
        state = State.Downloading
        runInterruptible(Dispatchers.IO) {
            // Already here if Toss was closed before it could go in.
            if (file.exists() && Scanner.fingerprint(file) == release.sha256) return@runInterruptible
            folder.mkdirs()
            val part = File(folder, "part")
            open("download/v${release.version}/${release.file}").use { from -> part.outputStream().use { from.copyTo(it, release.size, ::tooLong) } }
            if (Scanner.fingerprint(part) != release.sha256 || !part.renameTo(file)) { part.delete(); throw IOException("untrusted") }
        }
        staged = file
        ready = release.version
        return State.Ready
    }

    private fun tooLong(): Nothing = throw IOException("Too long")
    private fun small(path: String) = ByteArrayOutputStream().also { out -> open(path).use { it.copyTo(out, 64 shl 10, ::tooLong) } }.toByteArray()

    private fun open(path: String) = (URL("$server/$path").openConnection() as HttpURLConnection).run {
        connectTimeout = 15_000
        readTimeout = 30_000
        if (responseCode != 200) { disconnect(); throw IOException("$responseCode") }
        inputStream
    }

    /** Android asks the first time. After that, updates can go in without a word. */
    fun installQuietly() {
        if (isAutomatic && Build.VERSION.SDK_INT >= 31 && app.packageManager.canRequestPackageInstalls()) install(isQuiet = true)
    }

    /** Android closes Toss to replace it, and keeps its settings. */
    fun install(isQuiet: Boolean = false) {
        val file = staged ?: return
        scope.launch(Dispatchers.IO) {
            runCatching {
                val installer = app.packageManager.packageInstaller
                installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
                val params = SessionParams(SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(app.packageName)
                    setSize(file.length())
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(if (isQuiet) SessionParams.USER_ACTION_NOT_REQUIRED else SessionParams.USER_ACTION_REQUIRED)
                }
                val id = installer.createSession(params)
                installer.openSession(id).use { session ->
                    session.openWrite("toss", 0, file.length()).use { out -> file.inputStream().use { it.copyTo(out) }; session.fsync(out) }
                    // Android fills in the result, so this one has to be mutable. It only ever reaches our own receiver.
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                    val reply = Intent(app, UpdateReceiver::class.java).putExtra(QUIET, isQuiet)
                    session.commit(PendingIntent.getBroadcast(app, id, reply, flags).intentSender)
                }
            }.onFailure { withContext(Dispatchers.Main) { fail() } }
        }
    }

    fun fail() {
        staged = null
        ready = null
        state = State.Failed
    }

    companion object {
        const val QUIET = "quiet"
        @SuppressLint("StaticFieldLeak") // Holds the application, which lives as long as the process.
        var shared: Updates? = null
    }
}

/** Hears from Android how an update is going. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // Never pops up over something else. The button in Toss asks instead.
                if (intent.getBooleanExtra(Updates.QUIET, false)) return
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
            // The person said no, or it was replaced by a newer try. It can still go in later.
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> {}
            else -> Updates.shared?.fail()
        }
    }
}
