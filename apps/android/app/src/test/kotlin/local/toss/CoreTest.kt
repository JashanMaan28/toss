package local.toss

import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreTest {
    private fun ByteArray.little() = BigInteger(1, reversedArray())

    @Test fun `public key uses Android's layout`() {
        val (body, name) = String(AdbKey.create().publicKey("toss@phone")).trimEnd('\u0000').split(' ')
        val data = Base64.getDecoder().decode(body)
        assertEquals("toss@phone", name)
        assertEquals(524, data.size)
        val fields = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val word = BigInteger.ONE.shiftLeft(32)
        val n = data.copyOfRange(8, 264).little()
        assertEquals(64, fields.getInt(0))
        assertEquals(2048, n.bitLength())
        // n * n0inv must be -1 mod 2^32
        assertEquals(word - BigInteger.ONE, (n * BigInteger.valueOf(fields.getInt(4).toLong() and 0xffffffffL)).mod(word))
        assertEquals(BigInteger.ONE.shiftLeft(4096).mod(n), data.copyOfRange(264, 520).little())
        assertEquals(65537, fields.getInt(520))
    }

    @Test fun `signs tokens the way adbd checks them`() {
        val key = AdbKey.create()
        val token = ByteArray(20) { it.toByte() }
        val n = Base64.getDecoder().decode(String(key.publicKey("x")).substringBefore(' ')).copyOfRange(8, 264).little()
        val plain = BigInteger(1, key.sign(token)).modPow(BigInteger.valueOf(65537), n).toByteArray()
        // 01 ff.. 00, then the SHA-1 prefix and the token
        assertEquals(255, plain.size)
        assertEquals(1, plain[0].toInt())
        assertArrayEquals(token, plain.copyOfRange(plain.size - 20, plain.size))
    }

    @Test fun `keys survive saving`() {
        val key = AdbKey.create()
        assertArrayEquals(key.publicKey("a"), AdbKey.load(key.encoded).publicKey("a"))
    }

    @Test fun `reads addresses`() {
        assertEquals("192.168.1.20" to 5555, parseAddress(" 192.168.1.20 ")?.let { it.host to it.port })
        assertEquals("10.0.0.5" to 41234, parseAddress("10.0.0.5:41234")?.let { it.host to it.port })
        for (bad in listOf("", "tv", "300.1.1.1", "1.2.3", "10.0.0.5:0", "10.0.0.5:99999", "10.0.0.5:abc")) assertNull(bad, parseAddress(bad))
    }

    @Test fun `package names can't carry commands`() {
        assertTrue(isPackageName("com.example.app_2"))
        for (bad in listOf("app", "a.b; reboot", "a.b\$(id)", "a.b\nreboot", "a b.c", "../a.b", "a.b'")) assertFalse(bad, isPackageName(bad))
    }

    @Test fun `finds the reason in Android's reply`() {
        assertEquals("INSTALL_FAILED_VERSION_DOWNGRADE", InstallException("Failure [INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected]").code)
        assertEquals("DELETE_FAILED_DEVICE_POLICY_MANAGER", InstallException("Failure [DELETE_FAILED_DEVICE_POLICY_MANAGER]").code)
        assertEquals("UNKNOWN", InstallException("cmd: not found").code)
    }

    @Test fun `offers the right way out`() {
        val tv = TvDetails("AFTS", 28, listOf("arm64-v8a", "armeabi-v7a"))
        assertEquals(Problem.Fix.Replace, problem(InstallException("[INSTALL_FAILED_UPDATE_INCOMPATIBLE]"), "App", tv).fix)
        assertNull(problem(PackageException(PackageException.Reason.TooOld, minSdk = 33), "App", tv).fix)
        assertEquals(Problem.Fix.Retry, problem(AdbException(AdbException.Reason.Disconnected), "App", tv).fix)
        assertTrue(problem(ScanException(ScanException.Reason.Unknown), "App", tv).canContinue)
    }

    private val signer = java.security.KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
    private val key = java.util.Base64.getEncoder().encodeToString(signer.public.encoded)
    private fun list(version: String = "1.2.0", file: String = "Toss.apk") =
        """{"version":"$version","mac":{"file":"Toss-mac.zip","size":1,"sha256":"${"a".repeat(64)}"},"android":{"file":"$file","size":9,"sha256":"${"b".repeat(64)}"}}""".toByteArray()
    private fun sign(data: ByteArray) = java.security.Signature.getInstance("SHA256withECDSA").run { initSign(signer.private); update(data); sign() }

    @Test fun `only a signed list is read`() {
        val release = Release.read(list(), sign(list()), key)!!
        assertEquals(listOf("1.2.0", "Toss.apk", 9L, "b".repeat(64)), listOf(release.version, release.file, release.size, release.sha256))
        assertEquals(null, Release.read(list("9.9.9"), sign(list()), key))
        assertEquals(null, Release.read(list(), sign(list())))
        assertEquals(null, Release.read(list(), ByteArray(0), key))
        val odd = list(file = "../evil.apk")
        assertEquals(null, Release.read(odd, sign(odd), key))
    }

    @Test fun `versions compare as numbers`() {
        assertTrue(Release.isNewer("1.10.0", "1.9.9") && Release.isNewer("2.0.0", "1.99.0"))
        for ((new, old) in listOf("1.1.0" to "1.1.0", "1.0.9" to "1.1.0", "1.2" to "1.1.0", "1.2.0" to "x")) assertTrue(!Release.isNewer(new, old))
    }

    @Test fun `another device can't take over a TV's name`() {
        val real = TvPlace("Den", "Den", "192.0.2.10")
        val other = TvPlace("Den", "Den", "192.0.2.66")
        val homes = mapOf("Den" to "192.0.2.10")
        for (order in listOf(listOf(real, other), listOf(other, real))) {
            assertEquals(listOf("Den" to "192.0.2.10", "Den (192.0.2.66)" to "192.0.2.66"), arrange(order, homes::get).map { it.id to it.host })
        }
        assertEquals("it keeps the name, and Toss asks", listOf(other), arrange(listOf(other), homes::get))
        assertEquals("a second TV with that name", "Den (192.0.2.66)", arrange(listOf(other), (homes + ("Den (192.0.2.66)" to "192.0.2.66"))::get).single().id)
        assertEquals(listOf("Den", "Den (192.0.2.66)"), arrange(listOf(real, other)) { null }.map { it.id })
    }

    @Test fun `copies stop at the limit`() {
        val out = java.io.ByteArrayOutputStream()
        val endless = object : java.io.InputStream() { override fun read() = 1; override fun read(b: ByteArray, off: Int, len: Int) = len }
        assertThrows(IllegalStateException::class.java) { endless.copyTo(out, 1_000_000) { error("too much") } }
        assertTrue(out.size() <= 1_000_000)
        assertEquals(3L, byteArrayOf(1, 2, 3).inputStream().copyTo(out, 3) { error("fits") })
    }

    @Test fun `help points at the first thing that's wrong`() {
        fun look(link: Link, answer: Answer? = Answer.Silent, isOnline: Boolean = true) = Checkup.of(isOnline, link, answer, false).let { it.title to it.steps.joinToString("") { step -> step.state.name.take(1) } }
        assertEquals("You’re not on Wi-Fi" to "BUUU", look(Link.Searching, null, false))
        assertEquals("Can’t find your TV" to "GBUU", look(Link.Searching, null))
        assertEquals("Your TV isn’t answering" to "GBUU", look(Link.Asleep))
        assertEquals("Checking your TV" to "GUUU", look(Link.Asleep, null))
        assertEquals("Debugging is off" to "GGBU", look(Link.Asleep, Answer.Closed))
        assertEquals("Debugging is off" to "GGBU", look(Link.Setup))
        assertEquals("Your TV hasn’t said yes" to "GGGB", look(Link.Approve))
        assertEquals("Everything works" to "GGGG", look(Link.Ready))
    }
}
