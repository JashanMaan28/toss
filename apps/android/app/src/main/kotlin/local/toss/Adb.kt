package local.toss

import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.math.BigInteger
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.interfaces.RSAPrivateCrtKey
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

class AdbException(val reason: Reason) : IOException(reason.name) {
    enum class Reason { Unreachable, NeedsPairing, NotApproved, Disconnected, TimedOut, Refused }
}

private fun fail(reason: AdbException.Reason): Nothing = throw AdbException(reason)

/** The key this phone shows to TVs. */
class AdbKey(private val key: RSAPrivateCrtKey) {
    val encoded: ByteArray get() = key.encoded

    fun sign(token: ByteArray): ByteArray = Cipher.getInstance("RSA/ECB/PKCS1Padding").run {
        init(Cipher.ENCRYPT_MODE, key)
        doFinal(SHA1_PREFIX + token)
    }

    /** Android's own layout: word count, -1/n mod 2^32, modulus, R^2 mod n, exponent. */
    fun publicKey(name: String): ByteArray {
        val word = BigInteger.ONE.shiftLeft(32)
        val out = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN)
        out.putInt(64).putInt(key.modulus.modInverse(word).negate().mod(word).toInt())
        out.put(little(key.modulus)).put(little(BigInteger.ONE.shiftLeft(4096).mod(key.modulus)))
        out.putInt(key.publicExponent.toInt())
        return "${Base64.getEncoder().encodeToString(out.array())} $name\u0000".toByteArray()
    }

    private fun little(value: BigInteger): ByteArray {
        val bytes = value.toByteArray().reversedArray()
        return bytes.copyOf(256)
    }

    companion object {
        private val SHA1_PREFIX = byteArrayOf(0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14)

        fun create() = AdbKey(KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair().private as RSAPrivateCrtKey)
        fun load(encoded: ByteArray) = AdbKey(KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(encoded)) as RSAPrivateCrtKey)
    }
}

/** A small ADB client that talks straight to the TV over Wi-Fi. */
class AdbConnection private constructor(private val socket: Socket) {
    private val scope = CoroutineScope(Dispatchers.IO + Job())
    private val input = DataInputStream(socket.getInputStream().buffered(1 shl 16))
    private val output: OutputStream = socket.getOutputStream()
    private val sending = Mutex()
    private val streams = ConcurrentHashMap<Int, Stream>()
    private val nextId = AtomicInteger(1)
    private var maxData = 4096

    /** Completes when the connection ends, for any reason. */
    val closed = CompletableDeferred<Unit>()

    private class Message(val command: Int, val arg0: Int, val arg1: Int, val data: ByteArray)

    /** `room` is how much the TV may answer. Anything longer isn't a TV answering a question. */
    private inner class Stream(val id: Int, var room: Long) {
        @Volatile var remote = 0
        val acks = Channel<Unit>(Channel.UNLIMITED)
        val data = Channel<ByteArray>(Channel.UNLIMITED)

        suspend fun awaitAck(timeout: Long): Boolean =
            withTimeoutOrNull(timeout) { acks.receiveCatching().isSuccess.also { if (!it && closed.isCompleted) fail(AdbException.Reason.Disconnected) } }
                ?: fail(AdbException.Reason.TimedOut)

        suspend fun readAll(timeout: Long): ByteArray {
            val parts = mutableListOf<ByteArray>()
            withTimeoutOrNull(timeout) { for (part in data) parts += part; true } ?: fail(AdbException.Reason.TimedOut)
            if (closed.isCompleted) fail(AdbException.Reason.Disconnected)
            val all = ByteArray(parts.sumOf { it.size })
            parts.fold(0) { at, part -> part.copyInto(all, at); at + part.size }
            return all
        }

        fun end() { acks.close(); data.close() }
    }

    private suspend fun send(command: Int, arg0: Int, arg1: Int, data: ByteArray = ByteArray(0), size: Int = data.size) = sending.withLock {
        withContext(Dispatchers.IO + NonCancellable) {
            var sum = 0
            for (i in 0 until size) sum += data[i].toInt() and 0xff
            val header = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN)
            header.putInt(command).putInt(arg0).putInt(arg1).putInt(size).putInt(sum).putInt(command.inv())
            try {
                output.write(header.array())
                output.write(data, 0, size)
            } catch (_: IOException) {
                close()
                fail(AdbException.Reason.Disconnected)
            }
        }
    }

    private fun receive(): Message {
        val header = ByteArray(24)
        input.readFully(header)
        val fields = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
        val command = fields.getInt(0)
        val size = fields.getInt(12)
        if (size !in 0..MAX_DATA || command.inv() != fields.getInt(20)) throw IOException("Not ADB")
        return Message(command, fields.getInt(4), fields.getInt(8), ByteArray(size).also(input::readFully))
    }

    private suspend fun handshake(key: AdbKey, name: String, onApproval: suspend () -> Unit) {
        send(CNXN, VERSION, MAX_DATA, "host::features=cmd,shell_v2\u0000".toByteArray())
        var hasSigned = false
        // A real TV needs three of these at most.
        repeat(16) {
            val message = try { receive() } catch (error: IOException) {
                fail(if (error is java.net.SocketTimeoutException && hasSigned) AdbException.Reason.NotApproved else AdbException.Reason.Disconnected)
            }
            when {
                message.command == STLS -> fail(AdbException.Reason.NeedsPairing)
                message.command == CNXN -> { maxData = minOf(message.arg1, MAX_DATA); return }
                message.command != AUTH || message.arg0 != 1 -> {}
                !hasSigned -> { hasSigned = true; send(AUTH, 2, 0, key.sign(message.data)) }
                else -> {
                    socket.soTimeout = 120_000
                    onApproval()
                    send(AUTH, 3, 0, key.publicKey(name))
                }
            }
        }
        fail(AdbException.Reason.Disconnected)
    }

    private suspend fun listen() {
        try {
            while (scope.isActive) {
                val message = receive()
                val stream = streams[message.arg1]
                when (message.command) {
                    OKAY -> stream?.run { remote = message.arg0; acks.trySend(Unit) }
                    WRTE -> if (stream == null) send(CLSE, message.arg1, message.arg0) else {
                        stream.room -= message.data.size + 64
                        if (stream.room < 0) throw IOException("Too much")
                        stream.data.trySend(message.data)
                        send(OKAY, stream.id, message.arg0)
                    }
                    CLSE -> streams.remove(message.arg1)?.run { end(); send(CLSE, id, message.arg0) }
                }
            }
        } catch (_: IOException) {} finally { close() }
    }

    fun close() {
        if (!closed.complete(Unit)) return
        runCatching { socket.close() }
        streams.values.forEach { it.end() }
        scope.cancel()
    }

    private suspend fun <T> open(command: String, longest: Long = 8L shl 20, use: suspend (Stream) -> T): T {
        if (closed.isCompleted) fail(AdbException.Reason.Disconnected)
        val stream = Stream(nextId.getAndIncrement(), longest)
        streams[stream.id] = stream
        try {
            send(OPEN, stream.id, 0, "exec:$command\u0000".toByteArray())
            if (!stream.awaitAck(20_000)) fail(AdbException.Reason.Refused)
            return use(stream)
        } finally {
            if (streams.remove(stream.id) != null && stream.remote != 0) withContext(NonCancellable) {
                runCatching { send(CLSE, stream.id, stream.remote) }
            }
        }
    }

    suspend fun output(command: String, timeout: Long = 20_000, longest: Long = 8L shl 20): ByteArray = open(command, longest) { it.readAll(timeout) }

    suspend fun run(command: String, timeout: Long = 20_000): String = output("$command 2>&1", timeout).decodeToString().trim()

    /** Streams bytes into a command's input and returns what the command printed. */
    suspend fun feed(source: InputStream, command: String, onSent: (Int) -> Unit): String = open(command) { stream ->
        val buffer = ByteArray(minOf(maxData, 256 * 1024))
        while (true) {
            val count = withContext(Dispatchers.IO) { source.readNBytesInto(buffer) }
            if (count == 0) break
            try { send(WRTE, stream.id, stream.remote, buffer, count) } catch (error: AdbException) { throw error }
            if (!stream.awaitAck(120_000)) break
            onSent(count)
        }
        stream.readAll(120_000).decodeToString().trim()
    }

    companion object {
        private const val CNXN = 0x4e584e43
        private const val AUTH = 0x48545541
        private const val OPEN = 0x4e45504f
        private const val OKAY = 0x59414b4f
        private const val CLSE = 0x45534c43
        private const val WRTE = 0x45545257
        private const val STLS = 0x534c5453
        private const val VERSION = 0x01000001
        private const val MAX_DATA = 1024 * 1024

        /** `onApproval` runs if the TV has to ask its owner first. Connecting then waits for the answer. */
        suspend fun connect(host: String, port: Int, key: AdbKey, name: String, onApproval: suspend () -> Unit): AdbConnection {
            val socket = Socket()
            // Blocking calls don't notice cancellation, but closing the socket ends them.
            return suspendCancellableCoroutine<Result<AdbConnection>> { done ->
                done.invokeOnCancellation { runCatching { socket.close() } }
                CoroutineScope(done.context + Dispatchers.IO).launch {
                    val result = runCatching {
                        try { socket.connect(InetSocketAddress(host, port), 4000) } catch (_: IOException) { fail(AdbException.Reason.Unreachable) }
                        socket.tcpNoDelay = true
                        socket.keepAlive = true
                        socket.soTimeout = 5000
                        AdbConnection(socket).also { it.handshake(key, name, onApproval) }
                    }
                    if (result.isFailure) runCatching { socket.close() }
                    done.resumeWith(Result.success(result))
                }
            }.getOrThrow().apply {
                socket.soTimeout = 0
                scope.launch { listen() }
            }
        }
    }
}

/** Fills as much of the buffer as the stream can. `InputStream.readNBytes` needs Android 13. */
private fun InputStream.readNBytesInto(buffer: ByteArray): Int {
    var filled = 0
    while (filled < buffer.size) {
        val count = read(buffer, filled, buffer.size - filled)
        if (count < 0) break
        filled += count
    }
    return filled
}
