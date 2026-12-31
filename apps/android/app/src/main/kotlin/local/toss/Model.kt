package local.toss

import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

enum class Link { Searching, Choose, Connecting, Asleep, Moved, Setup, Approve, Ready }
enum class Look(val label: String) { System("System"), Light("Light"), Dark("Dark") }

/** An app on this phone that can be tossed to the TV. */
class PhoneApp(val id: String, val name: String, val art: Art)

/** Something waiting to be installed. */
class Item(val name: String, val art: Art?, val appId: String? = null, val uri: Uri? = null) {
    /** Fingerprints of what was scanned. */
    var scanned: List<String>? = null
    /** Fingerprints the person said yes to. If the app changes after that, it's scanned again. */
    var approved: List<String>? = null
}

data class Install(val item: Item, val key: Long, val stage: Stage = Stage.Reading, val info: AppInfo? = null, val problem: Problem? = null) {
    sealed interface Stage {
        data object Reading : Stage
        data object Scanning : Stage
        /** Nothing was found. Waits for a yes. */
        data object Clean : Stage
        data class Sending(val sent: Long, val total: Long) : Stage
        data object Finishing : Stage
        data object Done : Stage
        data object Failed : Stage
    }

    val name get() = info?.label ?: item.name
    val art get() = info?.art ?: item.art
    val isActive get() = stage != Stage.Done && stage != Stage.Failed
    val isWorking get() = isActive && stage != Stage.Clean
    val progress get() = when (stage) {
        is Stage.Sending -> if (stage.total > 0) stage.sent.toFloat() / stage.total else 0f
        Stage.Finishing, Stage.Done -> 1f
        else -> 0f
    }
}

/** Everything the app knows and does. Lives as long as the process, so installs outlast the screen. */
class Model(private val app: Application) {
    private val scope: CoroutineScope = MainScope()
    private val store = app.getSharedPreferences("toss", Context.MODE_PRIVATE)

    var link by mutableStateOf(Link.Searching); private set
    var tvs by mutableStateOf(emptyList<TvPlace>()); private set
    var selectedId by mutableStateOf(store.getString("tv", null)); private set
    var details by mutableStateOf<TvDetails?>(null); private set
    var apps by mutableStateOf<List<TvApp>?>(null); private set
    var phoneApps by mutableStateOf<List<PhoneApp>?>(null); private set
    var install by mutableStateOf<Install?>(null); private set
    var launching by mutableStateOf<TvApp?>(null); private set
    var removing by mutableStateOf(emptySet<String>()); private set
    val queue = mutableStateListOf<Item>()
    /** Files another app sent. They wait for a yes, or any app could put things on the TV. */
    var offered by mutableStateOf(emptyList<Item>()); private set

    var look by mutableStateOf(Look.entries.firstOrNull { it.name == store.getString("look", null) } ?: Look.System); private set
    var opensAfterInstall by mutableStateOf(store.getBoolean("open", false)); private set
    var scanKey by mutableStateOf(store.getString("scanKey", null)); private set
    val updates = Updates(app, scope, store)

    /** First-run questions, before there's any TV to talk about. */
    enum class Guide { Welcome, Debugging }
    var guide by mutableStateOf(if (selectedId == null && store.getStringSet("known", emptySet())!!.isEmpty() && !store.getBoolean("welcomed", false)) Guide.Welcome else null); private set
    /** What the person said they have. Used until the TV itself says. */
    var isLikelyAndroid by mutableStateOf(store.getBoolean("isAndroid", false)); private set
    var isShowingHelp by mutableStateOf(false); private set
    /** What the TV last did when knocked on. Only checked while help is open. */
    private var answer by mutableStateOf<Answer?>(null)
    private var isOnline by mutableStateOf(true)
    private var knocking: Job? = null
    /** Set when Toss opened something itself, like the file picker, and expects to be back. */
    var isStepAside = false

    /** Tests point this at a server of their own. */
    var scanServer: String? = null

    val selected get() = tvs.firstOrNull { it.id == selectedId }
    /** Where a TV was when it was chosen. */
    private fun home(id: String) = store.getString("home:$id", null) ?: id.takeIf { manual.any { it.id == id } }
    private fun setHome(place: TvPlace) = store.edit { putString("home:${place.id}", place.address) }
    /**
     * The new address, if the chosen TV shows up somewhere else. A name proves nothing: another device could borrow it
     * and use this phone's approval to get into the real TV. So Toss stays away until the person says it's theirs.
     */
    var moved by mutableStateOf<String?>(null); private set
    val tvName get() = selected?.name ?: selectedId ?: "Your TV"
    /** Fire TV models all start with AFT. */
    val kind get() = if (details?.model?.startsWith("AFT") == true) TvPlace.Kind.Fire else selected?.kind ?: TvPlace.Kind.Unknown
    val isBusy get() = install?.isActive == true

    private var manual = store.getStringSet("addresses", emptySet())!!.mapNotNull(::parseAddress)
    private var found = emptyList<TvPlace>()
    private var trusted by mutableStateOf<Set<String>>(store.getStringSet("known", emptySet())!!)
    private var tv: Tv? = null
    private var lastSeen = 0L
    private var hasTried = false
    private var isApproving = false
    private var startedLooking = SystemClock.elapsedRealtime()
    private var connecting: Job? = null
    private var work: Job? = null
    private var launch: Job? = null
    private val isVisible = MutableStateFlow(false)
    private val wake = MutableStateFlow(0)
    private val discovery = Discovery(app) { found = it; refresh() }
    private val key by lazy {
        val file = File(app.noBackupFilesDir, "key")
        if (file.exists()) AdbKey.load(file.readBytes()) else AdbKey.create().also { file.writeBytes(it.encoded) }
    }

    init {
        // Left over if the app was closed while installing.
        scope.launch(Dispatchers.IO) { app.cacheDir.listFiles()?.filter { it.name.startsWith("open-") || it.name.startsWith("tv-") }?.forEach { it.deleteRecursively() } }
        scope.launch { keepConnected() }
    }

    // Connecting

    fun onVisible(isShown: Boolean) {
        if (isShown == isVisible.value) return
        isVisible.value = isShown
        if (isShown) {
            startedLooking = SystemClock.elapsedRealtime()
            discovery.start()
            refresh()
            loadPhoneApps()
            updates.checkNowAndThen()
        } else {
            discovery.stop()
            // Nobody's looking and nothing's going on, so this is the moment for a waiting update.
            if (updates.ready != null && !isStepAside && !isBusy && queue.isEmpty()) scope.launch {
                delay(1500)
                if (!isVisible.value && !isBusy) updates.installQuietly()
            }
        }
    }

    private suspend fun keepConnected() {
        while (true) {
            if (!isVisible.value && install?.isWorking != true) {
                // Lets go of the TV when nobody's looking.
                if (withTimeoutOrNull(30_000) { isVisible.first { it } } == null) {
                    tv?.adb?.close()
                    isVisible.first { it }
                }
            }
            if (tv == null) tryConnecting()
            else if (install?.isWorking != true && SystemClock.elapsedRealtime() - lastSeen > 10_000) checkAlive()
            refresh()
            val now = wake.value
            withTimeoutOrNull(1500) { wake.first { it != now } }
        }
    }

    /** A TV that's switched off doesn't say goodbye, so ask now and then. */
    private suspend fun checkAlive() {
        val current = tv ?: return
        runCatching { current.adb.run("echo", 4000) }.onSuccess { lastSeen = SystemClock.elapsedRealtime() }.onFailure { current.adb.close() }
    }

    private suspend fun tryConnecting() {
        val target = selected ?: return
        if (home(target.id)?.let { it != target.address } == true) return
        val attempt = scope.launch {
            try {
                val adb = AdbConnection.connect(target.host, target.port, withContext(Dispatchers.Default) { key }, "toss@phone") {
                    withContext(Dispatchers.Main) { isApproving = true; refresh() }
                }
                val candidate = Tv(adb)
                val found = try { candidate.details() } catch (error: Exception) { adb.close(); throw error }
                if (selectedId != target.id) return@launch adb.close()
                tv = candidate
                details = found
                lastSeen = SystemClock.elapsedRealtime()
                if (target.id !in trusted) {
                    trusted = trusted + target.id
                    store.edit { putStringSet("known", trusted) }
                }
                if (home(target.id) == null) setHome(target)
                scope.launch {
                    adb.closed.await()
                    if (tv === candidate) { tv = null; refresh(); wake.value++ }
                }
                scope.launch { loadApps() }
                startNext()
            } catch (error: CancellationException) { throw error } catch (_: Exception) {} finally {
                isApproving = false
                if (selectedId == target.id) hasTried = true
            }
        }
        connecting = attempt
        attempt.join()
    }

    private fun refresh() {
        val id = selectedId
        // Whoever was chosen by address stays known by it.
        val named = found.map { place -> if (place.address == id && manual.any { it.id == id }) place.copy(id = place.address) else place }
        tvs = arrange(named + manual.filter { m -> named.none { it.address == m.address } }, ::home)
        moved = selected?.let { place -> place.address.takeIf { address -> home(place.id)?.let { it != address } == true } }
        link = when {
            tv != null -> Link.Ready
            isApproving -> Link.Approve
            selected == null -> {
                // Gives the TV used last time a moment to show up before offering others.
                val isAwaiting = id != null && SystemClock.elapsedRealtime() - startedLooking < 6000
                if (id != null && id in trusted && !isAwaiting) Link.Asleep else if (tvs.isEmpty() || isAwaiting) Link.Searching else Link.Choose
            }
            moved != null -> Link.Moved
            !hasTried -> Link.Connecting
            id in trusted -> Link.Asleep
            else -> Link.Setup
        }
    }

    private fun disconnect() {
        work?.cancel()
        connecting?.cancel()
        launch?.cancel()
        val old = tv
        tv = null
        details = null
        apps = null
        install = null
        launching = null
        hasTried = false
        isApproving = false
        old?.adb?.close()
    }

    fun select(place: TvPlace) {
        finishGuide()
        if (place.id == selectedId) return
        disconnect()
        selectedId = place.id
        store.edit { putString("tv", place.id) }
        if (home(place.id) == null && place.id !in trusted) setHome(place)
        refresh()
        wake.value++
    }

    /** The person says the TV really is at this new address. */
    fun confirmMove(address: String?) {
        val place = selected ?: return
        if (address == null || address != moved || address != place.address) return
        hasTried = false
        setHome(place)
        refresh()
        wake.value++
    }

    fun add(address: String): Boolean {
        val place = parseAddress(address) ?: return false
        tvs.firstOrNull { it.host == place.host && it.port == place.port }?.let { select(it); return true }
        manual = manual + place
        store.edit { putStringSet("addresses", manual.map { it.id }.toSet()) }
        refresh()
        select(place)
        return true
    }

    fun forget() {
        val id = selectedId ?: return
        disconnect()
        selectedId = null
        trusted = trusted - id
        manual = manual.filter { it.id != id }
        store.edit { remove("tv").remove("home:$id").putStringSet("known", trusted).putStringSet("addresses", manual.map { it.id }.toSet()) }
        refresh()
    }

    // Setting up

    fun choose(isAndroid: Boolean) {
        isLikelyAndroid = isAndroid
        store.edit { putBoolean("isAndroid", isAndroid) }
        guide = Guide.Debugging
    }

    fun finishGuide() {
        guide = null
        store.edit { putBoolean("welcomed", true) }
    }

    /** Where the person is on the way to their first connected TV, out of three. Null once they've been there. */
    val setupStep get() = when {
        trusted.isNotEmpty() || install != null || isShowingHelp || guide == Guide.Welcome -> null
        guide == Guide.Debugging || link == Link.Setup -> 1
        link == Link.Approve -> 3
        link == Link.Searching || link == Link.Choose || link == Link.Connecting -> 2
        else -> null
    }

    // Help

    fun showHelp(isShown: Boolean) {
        knocking?.cancel()
        isShowingHelp = isShown
        answer = null
        if (isShown) knocking = scope.launch {
            while (true) {
                isOnline = isOnWifi(app)
                answer = selected?.takeIf { moved == null }?.let { knock(it.host, it.port) }
                delay(2000)
            }
        }
    }

    val checkup get() = Checkup.of(isOnline, link, answer, if (kind == TvPlace.Kind.Unknown) isLikelyAndroid else kind == TvPlace.Kind.Android)

    // Installing

    fun add(item: Item) {
        queue += item
        startNext()
    }

    private fun items(uris: List<Uri>) = uris.map { Item(nameOf(app, it).substringBeforeLast('.'), null, uri = it) }
    fun add(uris: List<Uri>) = items(uris).forEach(::add)
    fun offer(uris: List<Uri>) { offered = offered + items(uris) }
    fun answer(isYes: Boolean) {
        val items = offered
        offered = emptyList()
        if (isYes) items.forEach(::add)
    }

    private fun startNext() {
        val target = tv ?: return
        val tvDetails = details ?: return
        if (isBusy || queue.isEmpty()) return
        val new = Install(queue.removeAt(0), SystemClock.elapsedRealtimeNanos())
        begin(new, target, tvDetails)
    }

    private fun begin(new: Install, target: Tv, tvDetails: TvDetails) {
        install = new
        // Android refuses this from the background. The install still runs, just without the notification.
        val _ = runCatching { ContextCompat.startForegroundService(app, Intent(app, InstallService::class.java)) }
        work = scope.launch { perform(new, target, tvDetails) }
    }

    private fun update(key: Long, change: Install.() -> Install) { install?.takeIf { it.key == key }?.let { install = it.change() } }

    private suspend fun perform(new: Install, target: Tv, tvDetails: TvDetails) {
        var opened: OpenPackage? = null
        try {
            val item = new.item
            opened = if (item.appId != null) openInstalled(app, item.appId) else openFile(app, item.uri!!)
            val info = opened.info
            update(new.key) { copy(info = info) }
            val fitted = opened.fit(tvDetails)

            val key = scanKey
            val sums = if (key != null) Scanner.fingerprints(fitted) else null
            if (key != null && sums != null && sums != item.approved) {
                update(new.key) { copy(stage = Install.Stage.Scanning) }
                item.scanned = sums
                val verdict = (scanServer?.let { Scanner(key, it) } ?: Scanner(key)).check(sums)
                if (verdict.flagged > 0) {
                    val title = if (verdict.flagged > 2) "Malware found" else "This might be malware"
                    val detail = "${verdict.flagged} of ${verdict.scanners} scanners flagged it. Nothing was sent to your TV."
                    return update(new.key) { copy(stage = Install.Stage.Failed, problem = Problem(title, detail, canContinue = true)) }
                }
                return update(new.key) { copy(stage = Install.Stage.Clean) }
            }

            target.install(fitted, tvDetails.sdk) { step ->
                update(new.key) {
                    copy(stage = when (step) {
                        is Step.Sending -> Install.Stage.Sending(step.sent, step.total)
                        Step.Finishing -> Install.Stage.Finishing
                    })
                }
            }
            lastSeen = SystemClock.elapsedRealtime()
            update(new.key) { copy(stage = Install.Stage.Done) }
            loadApps(justInstalled = info)
            if (queue.isNotEmpty()) delay(1200) else if (opensAfterInstall && install?.key == new.key) open(info.id)
        } catch (error: CancellationException) {
            if (install?.key == new.key) install = null
        } catch (error: Exception) {
            return update(new.key) { copy(stage = Install.Stage.Failed, problem = problem(error, new.name, tvDetails)) }
        } finally {
            withContext(NonCancellable + Dispatchers.IO) { opened?.close() }
        }
        // Not from here: this job may have just been cancelled.
        scope.launch { startNext() }
    }

    /** Up next, but there's no TV yet. */
    val waiting get() = queue.firstOrNull()?.takeIf { install == null && link != Link.Ready }

    fun cancel() {
        if (waiting != null) queue.clear()
        else if (install?.stage == Install.Stage.Clean) dismiss()
        else work?.cancel()
    }

    fun dismiss() {
        if (install?.isWorking == true) return
        install = null
        startNext()
    }

    private fun again(item: Item) {
        install = null
        queue.add(0, item)
        startNext()
    }

    /** Installs after a scan, whatever it found. */
    fun proceed() {
        val scanned = install?.takeIf { it.stage == Install.Stage.Clean || it.problem?.canContinue == true } ?: return
        scanned.item.approved = scanned.item.scanned
        val target = tv
        val tvDetails = details
        if (target == null || tvDetails == null) again(scanned.item)
        else begin(scanned.copy(stage = Install.Stage.Reading, problem = null), target, tvDetails)
    }

    fun fix() {
        val failed = install ?: return
        when (failed.problem?.fix) {
            Problem.Fix.Retry -> again(failed.item)
            Problem.Fix.Replace -> scope.launch {
                failed.info?.let { val _ = runCatching { tv?.remove(it.id) } }
                if (install?.key == failed.key) again(failed.item)
            }
            null -> {}
        }
    }

    // Settings

    fun choose(new: Look) { look = new; store.edit { putString("look", new.name) } }
    fun openAfterInstall(isOn: Boolean) { opensAfterInstall = isOn; store.edit { putBoolean("open", isOn) } }
    fun stopScanning() { scanKey = null; store.edit { remove("scanKey") } }

    /** Turns scanning on once VirusTotal accepts the key. Returns what's wrong otherwise. */
    suspend fun startScanning(key: String): String? {
        if (!Regex("[0-9a-fA-F]{64}").matches(key)) return "Keys are 64 letters and numbers."
        try { (scanServer?.let { Scanner(key, it) } ?: Scanner(key)).checkKey() } catch (error: ScanException) {
            when (error.reason) {
                ScanException.Reason.BadKey -> return "VirusTotal doesn’t know this key."
                ScanException.Reason.Offline -> return "Couldn’t reach VirusTotal."
                else -> {}
            }
        }
        scanKey = key
        store.edit { putString("scanKey", key) }
        return null
    }

    // Apps on this phone

    private fun loadPhoneApps() {
        scope.launch {
            val old = phoneApps.orEmpty().associateBy { it.id }
            phoneApps = withContext(Dispatchers.IO) {
                val manager = app.packageManager
                manager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                    .map { it.activityInfo.applicationInfo }.distinctBy { it.packageName }
                    .filter { it.flags and ApplicationInfo.FLAG_SYSTEM == 0 && it.packageName != app.packageName }
                    .map { info -> old[info.packageName] ?: PhoneApp(info.packageName, manager.getApplicationLabel(info).toString(), artwork(manager.getApplicationIcon(info), false)) }
                    .sortedBy { it.name.lowercase() }
            }
        }
    }

    // Apps on the TV

    private suspend fun loadApps(justInstalled: AppInfo? = null) {
        val current = tv ?: return
        val old = apps.orEmpty()
        val list = runCatching { current.apps() }.getOrElse { return }
        if (tv !== current) return
        val order = old.withIndex().associate { it.value.id to it.index }
        apps = withContext(Dispatchers.IO) {
            list.map { a ->
                if (a.id == justInstalled?.id) a.copy(info = justInstalled).also(::write)
                else a.copy(info = old.firstOrNull { it.path == a.path }?.info ?: read(a))
            }
        // New apps go first; everything else keeps its place.
        }.sortedWith(compareBy({ if (it.id == justInstalled?.id) -1 else order[it.id] ?: order.size }, { it.name.lowercase() }))
        for (a in list) {
            if (apps?.firstOrNull { it.path == a.path }?.info != null) continue
            val info = try { current.info(app, a) } catch (error: CancellationException) { throw error } catch (_: Exception) { continue }
            if (tv !== current) return
            withContext(Dispatchers.IO) { write(a.copy(info = info)) }
            apps = apps?.map { if (it.path == a.path) it.copy(info = info) else it }
        }
    }

    fun open(id: String) {
        val current = tv ?: return
        val target = apps?.firstOrNull { it.id == id } ?: install?.info?.takeIf { it.id == id }?.let { TvApp(id, "", it) } ?: return
        launch?.cancel()
        if (!isBusy) install = null
        launching = target
        launch = scope.launch {
            try { current.open(id); delay(2200) } catch (error: CancellationException) { throw error } catch (_: Exception) {
                fail(target, Problem("Couldn’t open ${target.name}", "Open it from your TV instead."))
            }
            launching = null
            startNext()
        }
    }

    fun remove(target: TvApp) {
        val current = tv ?: return
        removing = removing + target.id
        scope.launch {
            try {
                current.remove(target.id)
                apps = apps?.filter { it.id != target.id }
                if (install?.info?.id == target.id) dismiss()
            } catch (_: Exception) {
                fail(target, Problem("Couldn’t remove ${target.name}", "Remove it in your TV’s settings."))
            }
            removing = removing - target.id
        }
    }

    private fun fail(target: TvApp, problem: Problem) {
        if (!isBusy) install = Install(Item(target.name, target.info?.art), SystemClock.elapsedRealtimeNanos(), Install.Stage.Failed, target.info, problem)
    }

    /** Names and artwork by install path, which Android changes on every update. */
    private fun cached(a: TvApp, type: String) = File(app.cacheDir, "apps/" + MessageDigest.getInstance("SHA-256").digest(a.path.toByteArray()).joinToString("") { "%02x".format(it) } + type)

    private fun read(a: TvApp): AppInfo? = runCatching {
        val json = JSONObject(cached(a, ".json").readText())
        val image = BitmapFactory.decodeFile(cached(a, ".png").path)?.asImageBitmap()
        AppInfo(a.id, json.getString("label"), 1, emptySet(), json.getBoolean("isForTv"), image?.let { Art(it, json.getBoolean("isBanner"), Color(json.getInt("tint"))) })
    }.getOrNull()

    private fun write(a: TvApp) {
        val info = a.info ?: return
        val _ = runCatching {
            cached(a, ".json").parentFile?.mkdirs()
            info.art?.let { art -> cached(a, ".png").outputStream().use { art.image.asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) } }
            cached(a, ".json").writeText(JSONObject().put("label", info.label).put("isForTv", info.isForTv).put("isBanner", info.art?.isBanner == true).put("tint", (info.art?.tint ?: IdleGlow).argb()).toString())
        }
    }
}
