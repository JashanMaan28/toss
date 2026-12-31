package local.toss

import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.runInterruptible
import org.json.JSONException
import org.json.JSONObject

class ScanException(val reason: Reason) : Exception(reason.name) {
    enum class Reason { Unknown, PartlyUnknown, BadKey, Busy, Offline }
}

/** What VirusTotal's scanners say about a file. */
data class Verdict(val flagged: Int, val scanners: Int)

/** Looks apps up on VirusTotal. Sends only a fingerprint of the app, never the app itself. */
class Scanner(private val key: String, private val server: String = "https://www.virustotal.com", private val pause: Long = 16_000) {
    /** Checks everything that would be installed, the base first. One bad part is enough, whatever happens with the others. */
    suspend fun check(fingerprints: List<String>): Verdict {
        val seen = mutableListOf<Verdict>()
        val missed = mutableListOf<ScanException.Reason>()
        var isBaseUnknown = false
        for ((i, sum) in fingerprints.withIndex()) {
            try { seen += lookPatiently(sum) }
            catch (error: ScanException) {
                missed += error.reason
                if (i == 0) isBaseUnknown = error.reason == ScanException.Reason.Unknown
                // The rest would fail the same way.
                if (error.reason != ScanException.Reason.Unknown) break
            }
        }
        seen.maxByOrNull { it.flagged }?.takeIf { it.flagged > 0 }?.let { return it }
        missed.firstOrNull { it != ScanException.Reason.Unknown }?.let { throw ScanException(it) }
        if (isBaseUnknown) throw ScanException(ScanException.Reason.Unknown)
        if (missed.isNotEmpty()) throw ScanException(ScanException.Reason.PartlyUnknown)
        return seen.first()
    }

    /** Free keys allow four lookups a minute, and some apps have more parts than that. */
    private suspend fun lookPatiently(sha256: String): Verdict {
        repeat(4) {
            try { return runInterruptible(Dispatchers.IO) { look(sha256) } }
            catch (error: ScanException) { if (error.reason != ScanException.Reason.Busy) throw error }
            delay(pause)
        }
        return runInterruptible(Dispatchers.IO) { look(sha256) }
    }

    /** Throws `BadKey` if VirusTotal doesn't accept the key. The fingerprint is the standard antivirus test file's. */
    suspend fun checkKey() {
        runInterruptible(Dispatchers.IO) { look("275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f") }
    }

    private fun look(sha256: String): Verdict {
        try {
            val connection = URL("$server/api/v3/files/$sha256").openConnection() as HttpURLConnection
            connection.setRequestProperty("x-apikey", key)
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            try {
                when (connection.responseCode) {
                    200 -> {}
                    404 -> throw ScanException(ScanException.Reason.Unknown)
                    401, 403 -> throw ScanException(ScanException.Reason.BadKey)
                    429 -> throw ScanException(ScanException.Reason.Busy)
                    else -> throw ScanException(ScanException.Reason.Offline)
                }
                val text = connection.inputStream.bufferedReader().readText()
                val stats = JSONObject(text).getJSONObject("data").getJSONObject("attributes").getJSONObject("last_analysis_stats")
                val flagged = stats.getInt("malicious") + stats.optInt("suspicious")
                val scanners = flagged + stats.optInt("undetected") + stats.optInt("harmless")
                // A report nobody has filled in yet says nothing about the app.
                if (scanners == 0) throw ScanException(ScanException.Reason.Unknown)
                return Verdict(flagged, scanners)
            } finally { connection.disconnect() }
        } catch (_: IOException) {
            throw ScanException(ScanException.Reason.Offline)
        } catch (_: JSONException) {
            throw ScanException(ScanException.Reason.Offline)
        }
    }

    companion object {
        /** Of everything that would be installed, the base first. */
        suspend fun fingerprints(app: OpenPackage) = runInterruptible(Dispatchers.IO) { (app.parts.map { it.file } + app.dataFiles).map(::fingerprint) }

        fun fingerprint(file: File): String {
            val sum = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { from ->
                val buffer = ByteArray(1 shl 18)
                while (true) { val count = from.read(buffer); if (count < 0) break; sum.update(buffer, 0, count) }
            }
            return sum.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
