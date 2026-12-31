package local.toss

import android.annotation.SuppressLint
import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper

data class TvPlace(val id: String, val name: String, val host: String, val port: Int = 5555, val kind: Kind = Kind.Unknown) {
    enum class Kind { Fire, Android, Unknown }
    val address get() = if (port == 5555) host else "$host:$port"
}

/**
 * Any device can use any name. Ones with the same name stay apart, and the one at the address the person chose keeps it.
 * `home` says where a TV was when it was chosen.
 */
fun arrange(tvs: List<TvPlace>, home: (String) -> String?): List<TvPlace> {
    val taken = mutableSetOf<String>()
    return tvs.sortedBy { home(it.id) != it.address }.map { tv ->
        val other = "${tv.id} (${tv.address})"
        if (home(tv.id) != tv.address && (tv.id in taken || home(other) != null)) tv.copy(id = other, name = "${tv.name} (${tv.address})")
        else tv.also { taken += it.id }
    }
}

/** Accepts "192.168.1.20" or "192.168.1.20:5555". */
fun parseAddress(text: String): TvPlace? {
    val parts = text.trim().split(":")
    val numbers = parts[0].split(".")
    if (parts.size > 2 || numbers.size != 4 || numbers.any { !Regex("\\d{1,3}").matches(it) || it.toInt() > 255 }) return null
    val port = if (parts.size == 1) 5555 else parts[1].toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
    val id = if (port == 5555) parts[0] else "${parts[0]}:$port"
    return TvPlace(id, id, parts[0], port)
}

/** Finds TVs on the same Wi-Fi. Android 13 and older can look up only one at a time, so they queue. */
@Suppress("DEPRECATION")
@SuppressLint("NewApi")
class Discovery(context: Context, private val onChange: (List<TvPlace>) -> Unit) {
    private val manager = context.getSystemService(NsdManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val found = LinkedHashMap<String, TvPlace>()
    private val waiting = ArrayDeque<NsdServiceInfo>()
    private var isResolving = false
    private var listeners = emptyList<NsdManager.DiscoveryListener>()

    fun start() {
        if (listeners.isNotEmpty()) return
        listeners = listOf(FIRE, ANDROID).map { type ->
            Listener().also { runCatching { manager.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, it) } }
        }
    }

    fun stop() {
        listeners.forEach { runCatching { manager.stopServiceDiscovery(it) } }
        listeners = emptyList()
        waiting.clear()
        isResolving = false
    }

    private fun resolveNext() {
        if (isResolving) return
        val next = waiting.removeFirstOrNull() ?: return
        isResolving = true
        val done = { service: NsdServiceInfo? -> main.post { isResolving = false; service?.let(::add); resolveNext() }; Unit }
        runCatching {
            manager.resolveService(next, object : NsdManager.ResolveListener {
                override fun onResolveFailed(service: NsdServiceInfo, error: Int) = done(null)
                override fun onServiceResolved(service: NsdServiceInfo) = done(service)
            })
        }.onFailure { done(null) }
    }

    private fun add(service: NsdServiceInfo) {
        val address = if (Build.VERSION.SDK_INT >= 34) service.hostAddresses.firstOrNull { it is java.net.Inet4Address } else service.host
        val host = address?.hostAddress ?: return
        val isFire = "amzn" in service.serviceType
        // Fire TVs change their service name on restart, so they're remembered by the title they show.
        val name = (if (isFire) service.attributes["n"]?.decodeToString() ?: "Fire TV" else service.serviceName).take(80)
        if (host !in found && found.size >= 64) return
        if (!isFire && found[host]?.kind == TvPlace.Kind.Fire) return
        found[host] = TvPlace(name, name, host, kind = if (isFire) TvPlace.Kind.Fire else TvPlace.Kind.Android)
        onChange(found.values.toList())
    }

    private inner class Listener : NsdManager.DiscoveryListener {
        override fun onServiceFound(service: NsdServiceInfo) { main.post { waiting += service; resolveNext() } }
        override fun onServiceLost(service: NsdServiceInfo) {}
        override fun onDiscoveryStarted(type: String) {}
        override fun onDiscoveryStopped(type: String) {}
        override fun onStartDiscoveryFailed(type: String, error: Int) {}
        override fun onStopDiscoveryFailed(type: String, error: Int) {}
    }

    private companion object {
        const val FIRE = "_amzn-wplay._tcp"
        const val ANDROID = "_androidtvremote2._tcp"
    }
}
