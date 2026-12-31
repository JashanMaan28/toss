package local.toss

import android.net.Uri
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Runs the real thing against a TV or a TV emulator that has approved this phone:
 * ./gradlew connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.tv=10.0.2.2:15555
 */
@RunWith(AndroidJUnit4::class)
class TvTest {
    private val tools = InstrumentationRegistry.getInstrumentation()
    private val app = tools.targetContext.applicationContext as TossApp
    private val address = InstrumentationRegistry.getArguments().getString("tv")
    private val model get() = app.model
    private val sample = "com.toss.sample"

    private fun <T> main(work: () -> T): T { var result: Result<T>? = null; tools.runOnMainSync { result = runCatching(work) }; return result!!.getOrThrow() }

    private fun waitFor(what: String, seconds: Int = 40, isTrue: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + seconds * 1000
        while (!main(isTrue)) {
            if (SystemClock.elapsedRealtime() > end) throw AssertionError("Timed out: $what. Link ${model.link}, install ${model.install}")
            Thread.sleep(40)
        }
    }

    private fun asset(name: String): Uri {
        val file = File(app.cacheDir, name)
        tools.context.assets.open(name).use { from -> file.outputStream().use(from::copyTo) }
        return Uri.fromFile(file)
    }

    private fun install(name: String): Install {
        val uri = asset(name)
        main { model.dismiss(); model.add(listOf(uri)) }
        waitFor("$name to end") { model.install?.isWorking == false }
        return main { model.install!! }
    }

    private fun removeSample() {
        val old = main { model.apps?.firstOrNull { it.id == sample } } ?: return
        main { model.remove(old) }
        waitFor("removal") { model.apps?.none { it.id == sample } == true }
    }

    @Before fun connect() {
        assumeNotNull(address)
        main { model.onVisible(true); model.add(address!!) }
        waitFor("connection") { model.link == Link.Ready && model.apps != null }
        removeSample()
    }

    @After fun tidy() {
        if (address == null) return
        main { model.stopScanning(); model.scanServer = null; model.dismiss() }
        removeSample()
    }

    @Test fun asksWhenTheTvMoved() {
        val store = app.getSharedPreferences("toss", android.content.Context.MODE_PRIVATE)
        store.edit().putString("home:$address", "192.0.2.10").commit()
        // Lets go of the TV and comes back to it.
        main { model.select(TvPlace("elsewhere", "elsewhere", "192.0.2.1")); model.select(parseAddress(address!!)!!) }
        waitFor("the question") { model.link == Link.Moved && model.moved == address }
        Thread.sleep(2500)
        assertEquals("nothing happens without a yes", Link.Moved, model.link)
        main { model.confirmMove("192.0.2.10") }
        assertEquals(Link.Moved, model.link)
        main { model.confirmMove(address) }
        waitFor("reconnecting") { model.link == Link.Ready && model.apps != null }
        assertEquals(address, store.getString("home:$address", null))
        store.edit().remove("home:elsewhere").commit()
    }

    @Test fun refusesBundlesThatUnpackToMoreThanTheySay() {
        val bytes = java.io.ByteArrayOutputStream()
        java.util.zip.ZipOutputStream(bytes).use { zip ->
            zip.putNextEntry(java.util.zip.ZipEntry("base.apk"))
            repeat(64) { zip.write(ByteArray(1 shl 20)) }
        }
        val data = bytes.toByteArray()
        val index = data.indices.last { data[it] == 'P'.code.toByte() && data[it + 1] == 'K'.code.toByte() && data[it + 2].toInt() == 1 }
        for (claim in listOf(1, 0x7ffffff0)) {
            java.nio.ByteBuffer.wrap(data).order(java.nio.ByteOrder.LITTLE_ENDIAN).putInt(index + 24, claim)
            val file = File(app.cacheDir, "bomb.xapk").apply { writeBytes(data) }
            val error = runCatching { runBlocking { openFile(app, Uri.fromFile(file)) } }.exceptionOrNull()
            assertTrue("$error", error is PackageException)
            assertTrue(app.cacheDir.listFiles()!!.none { it.name.startsWith("open-") })
        }
    }

    @Test fun installsUpdatesAndReplaces() {
        val first = install("v2.apk")
        assertEquals(Install.Stage.Done, first.stage)
        assertEquals("Sample App", first.name)
        assertNotNull(first.art)
        waitFor("it to lead the list") { model.apps!!.first().id == sample }

        val older = install("v1.apk")
        assertEquals("Your TV has a newer version", older.problem?.title)
        main { model.fix() }
        waitFor("replacing") { model.install?.stage == Install.Stage.Done }

        assertEquals("Another copy is installed", install("other.apk").problem?.title)
        main { model.fix() }
        waitFor("replacing") { model.install?.stage == Install.Stage.Done }
    }

    @Test fun explainsWhatWontRun() {
        assertEquals("Wrong version for this TV", install("x86only.apk").problem?.title)
        assertEquals("Your TV is too old for it", install("future.apk").problem?.title)
        val notes = File(app.cacheDir, "notes.apk").apply { writeText("not an app") }
        main { model.dismiss(); model.add(listOf(Uri.fromFile(notes))) }
        waitFor("failure") { model.install?.problem != null }
        assertEquals("Can’t read this file", main { model.install!!.problem!!.title })
        assertTrue(main { model.apps!!.none { it.id == sample } })
    }

    @Test fun installsBundlesWithData() {
        install("bundle.xapk").let { assertEquals("${it.problem}", Install.Stage.Done, it.stage) }
        waitFor("tidying up") { app.cacheDir.listFiles()!!.none { it.name.startsWith("open-") } }
    }

    @Test fun readsArtFromTheTv() {
        install("v1.apk")
        // Forget what was learned while installing, so it has to be read back.
        val key = AdbKey.load(File(app.noBackupFilesDir, "key").readBytes())
        val place = parseAddress(address!!)!!
        runBlocking {
            val adb = AdbConnection.connect(place.host, place.port, key, "toss@phone") {}
            try {
                val tv = Tv(adb)
                val info = tv.info(app, tv.apps().first { it.id == sample })
                assertEquals("Sample App", info.label)
                assertNotNull(info.art)
                tv.open(sample)
            } finally { adb.close() }
        }
    }

    @Test fun scansBeforeSending() {
        val key = "ab".repeat(32)
        val sum = Scanner.fingerprint(File(asset("v1.apk").path!!))
        var flagged = 0
        val asked = mutableListOf<String>()
        val known = mutableSetOf(sum, "275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f")
        var isBusy = false
        ServerSocket(0, 5, InetAddress.getByName("127.0.0.1")).use { server ->
            thread { runCatching { while (true) server.accept().use { client ->
                val lines = generateSequence(client.getInputStream().bufferedReader()::readLine).takeWhile { it.isNotEmpty() }.toList()
                asked += lines[0]
                val isKnown = lines.any { it.equals("x-apikey: $key", ignoreCase = true) }
                val body = """{"data":{"attributes":{"last_analysis_stats":{"malicious":$flagged,"suspicious":0,"undetected":60,"harmless":0}}}}"""
                val status = if (!isKnown) "401 Unauthorized" else if (isBusy) "429 Too Many Requests".also { isBusy = false } else if (known.any { it in lines[0] }) "200 OK" else "404 Not Found"
                client.getOutputStream().write("HTTP/1.1 $status\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
            } } }
            model.scanServer = "http://127.0.0.1:${server.localPort}"
            assertEquals("Keys are 64 letters and numbers.", runBlocking { model.startScanning("nope") })
            assertEquals("VirusTotal doesn’t know this key.", runBlocking { model.startScanning("cd".repeat(32)) })
            assertNull(runBlocking { model.startScanning(key) })

            // Clean, but nothing happens until you say so.
            assertEquals(Install.Stage.Clean, install("v1.apk").stage)
            assertTrue(asked.last().contains(sum))
            main { model.cancel() }
            assertNull(main { model.install })
            assertTrue(main { model.apps!!.none { it.id == sample } })
            install("v1.apk")
            main { model.proceed() }
            waitFor("installing") { model.install?.stage == Install.Stage.Done }
            flagged = 12
            install("v1.apk").let { assertEquals("Malware found", it.problem?.title); assertTrue(it.problem!!.canContinue) }
            main { model.proceed() }
            waitFor("continuing anyway") { model.install?.stage == Install.Stage.Done }
            // A clean base says nothing about the parts that come with it.
            flagged = 0
            val parts = java.util.zip.ZipFile(File(asset("bundle.xapk").path!!)).use { zip ->
                zip.entries().asSequence().filter { !it.isDirectory }.associate { entry ->
                    entry.name to Scanner.fingerprint(File(app.cacheDir, "part.apk").apply { zip.getInputStream(entry).use { from -> outputStream().use(from::copyTo) } })
                }
            }
            // A bad part counts even if nobody has seen the base.
            known += parts.filterKeys { it.startsWith("config") }.values
            assertEquals("Nobody has checked this app", install("bundle.xapk").problem?.title)
            flagged = 12
            assertEquals("Malware found", install("bundle.xapk").problem?.title)
            flagged = 0
            known += parts.filterKeys { it.endsWith(".apk") }.values
            assertEquals("Part of this app is unchecked", install("bundle.xapk").problem?.title)
            known += parts.values
            assertEquals(Install.Stage.Clean, install("bundle.xapk").stage)
            main { model.cancel() }

            // Free keys get told to wait. A part that comes after that still counts.
            isBusy = true
            assertEquals(12, runBlocking { flagged = 12; Scanner(key, "http://127.0.0.1:${server.localPort}", pause = 50).check(listOf(sum)) }.flagged)

            // Saying yes to one file doesn't cover another put in its place.
            flagged = 0
            install("v1.apk")
            tools.context.assets.open("v2.apk").use { from -> File(app.cacheDir, "v1.apk").outputStream().use(from::copyTo) }
            main { model.proceed() }
            waitFor("scanning again") { model.install?.isWorking == false }
            assertEquals("Nobody has checked this app", main { model.install!!.problem?.title })
            assertEquals("Nobody has checked this app", install("v2.apk").problem?.title)
            main { model.proceed() }
            waitFor("continuing anyway") { model.install?.stage == Install.Stage.Done }
        }
        install("v2.apk").let { assertEquals("Couldn’t scan this app", it.problem?.title) }
    }
}
