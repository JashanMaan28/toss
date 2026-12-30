package local.toss

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible

/** What a TV does when knocked on. A closed door means it's on, but debugging isn't. */
enum class Answer { Open, Closed, Silent }

suspend fun knock(host: String, port: Int, timeout: Int = 1500): Answer = runInterruptible(Dispatchers.IO) {
    try { Socket().use { it.connect(InetSocketAddress(host, port), timeout) }; Answer.Open }
    catch (error: IOException) { if ("ECONNREFUSED" in error.toString() || "refused" in error.toString()) Answer.Closed else Answer.Silent }
}

fun isOnWifi(context: Context): Boolean {
    val manager = context.getSystemService(ConnectivityManager::class.java)
    val network = manager.getNetworkCapabilities(manager.activeNetwork) ?: return false
    return network.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || network.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
}

/** Works out which step between this phone and the TV is broken, and what to do about it. */
data class Checkup(val title: String, val detail: String, val steps: List<Step>, val needsAddress: Boolean = false) {
    enum class State(val label: String) { Good("OK"), Bad("Needs attention"), Unknown("Not checked yet") }
    data class Step(val name: String, val state: State)

    companion object {
        fun of(isOnline: Boolean, link: Link, answer: Answer?, isAndroid: Boolean): Checkup {
            val isDebugging = link == Link.Approve || link == Link.Ready
            // A TV that never connected but announces itself is on, even if it ignores the knock.
            val isOn = isDebugging || link == Link.Setup || answer == Answer.Open || answer == Answer.Closed
            val results = listOf(isOnline || isOn, isOn, isDebugging || answer == Answer.Open, link == Link.Ready)
            val broken = results.indexOf(false).let { if (it < 0) 4 else it }
            val isChecking = broken == 1 && link != Link.Choose && link != Link.Searching && (link == Link.Connecting || answer == null)
            val steps = listOf("This phone", "Your TV", "Debugging", "Approval").mapIndexed { i, name ->
                Step(name, if (i < broken) State.Good else if (i == broken && !isChecking) State.Bad else State.Unknown)
            }
            return when {
                isChecking -> Checkup("Checking your TV", "This takes a few seconds.", steps)
                broken == 0 -> Checkup("You’re not on Wi-Fi", "Join the same Wi-Fi as your TV.", steps)
                broken == 1 && link == Link.Choose -> Checkup("TV not listed?", "Turn it on and check that debugging is on. Use the same Wi-Fi as this phone.", steps, true)
                broken == 1 -> Checkup(if (link == Link.Searching) "Can’t find your TV" else "Your TV isn’t answering", "Turn it on. Use the same Wi-Fi as this phone, without a VPN.", steps, true)
                broken == 2 -> Checkup("Debugging is off", if (isAndroid) "On your TV, open Settings, System, Developer options. Turn on USB debugging." else "On your TV, open Settings, My Fire TV, Developer options. Turn on ADB debugging.", steps)
                broken == 3 -> Checkup("Your TV hasn’t said yes", "Tick Always allow on your TV. If it isn’t asking, restart the TV.", steps)
                else -> Checkup("Everything works", "Can’t find an app on your TV? Open it from the TV tab.", steps)
            }
        }
    }
}
