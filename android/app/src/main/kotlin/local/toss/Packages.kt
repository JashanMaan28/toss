package local.toss

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Resources
import android.content.res.XmlResourceParser
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.provider.OpenableColumns
import android.util.TypedValue
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipFile
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import org.xmlpull.v1.XmlPullParser

class PackageException(val reason: Reason, val minSdk: Int = 0, val abis: Set<String> = emptySet()) : Exception(reason.name) {
    enum class Reason { Unreadable, TooOld, WrongChip, NoSpace }
}

private fun unreadable(): Nothing = throw PackageException(PackageException.Reason.Unreadable)

val EXTENSIONS = setOf("apk", "apks", "xapk", "apkm")
fun isPackageName(name: String) = Regex("[A-Za-z0-9_]+(\\.[A-Za-z0-9_]+)+").matches(name)

/** An app's picture: its TV banner, or its icon. */
@Immutable
class Art(val image: ImageBitmap, val isBanner: Boolean, val tint: Color)

@Immutable
data class AppInfo(val id: String, val label: String, val minSdk: Int, val abis: Set<String>, val isForTv: Boolean, val art: Art?)

class Part(val file: File, val abi: String? = null)

/** Everything one install needs. `close` deletes whatever had to be unpacked. */
class OpenPackage(val info: AppInfo, val parts: List<Part>, val dataFiles: List<File> = emptyList(), private val scratch: File? = null) {
    fun close() { scratch?.deleteRecursively() }

    /** Drops splits for other chips, or explains why the app can't run on this TV. */
    fun fit(tv: TvDetails): OpenPackage {
        if (info.minSdk > tv.sdk) throw PackageException(PackageException.Reason.TooOld, minSdk = info.minSdk)
        if (info.abis.isEmpty()) return this
        val best = tv.abis.firstOrNull { it in info.abis } ?: throw PackageException(PackageException.Reason.WrongChip, abis = info.abis)
        return OpenPackage(info, parts.filter { it.abi == null || it.abi == best }, dataFiles, scratch)
    }
}

private fun abisIn(names: Sequence<String>) = names.map { it.split('/') }.filter { it.size == 3 && it[0] == "lib" }.map { it[1] }.toSet()
private fun abisOf(file: File) = ZipFile(file).use { zip -> abisIn(zip.entries().asSequence().map { it.name }) }

/** An app already on this phone, with all its splits. */
suspend fun openInstalled(context: Context, id: String): OpenPackage = runInterruptible(Dispatchers.IO) {
    val app = try { context.packageManager.getApplicationInfo(id, 0) } catch (_: PackageManager.NameNotFoundException) { unreadable() }
    val base = File(app.sourceDir)
    val splits = app.splitSourceDirs.orEmpty().map(::File)
    val info = readInfo(context, base) ?: unreadable()
    // The phone only has the splits for its own chip, so they all go.
    OpenPackage(info.copy(abis = info.abis + splits.flatMap(::abisOf)), (listOf(base) + splits).map { Part(it) })
}

private const val SPARE = 256L shl 20

/** Copies up to `limit` bytes. A few packed bytes can unpack to any amount, and another app can send without end. */
fun InputStream.copyTo(out: OutputStream, limit: Long, tooMuch: () -> Nothing): Long {
    val buffer = ByteArray(1 shl 18)
    var total = 0L
    while (true) {
        val count = read(buffer)
        if (count < 0) return total
        total += count
        if (total > limit) tooMuch()
        if (Thread.interrupted()) throw InterruptedException()
        out.write(buffer, 0, count)
    }
}

private fun noSpace(): Nothing = throw PackageException(PackageException.Reason.NoSpace)

/** A shared or chosen file: one APK, or a bundle of split APKs with optional data files. */
suspend fun openFile(context: Context, uri: Uri): OpenPackage = runInterruptible(Dispatchers.IO) {
    val scratch = File(context.cacheDir, "open-${System.nanoTime()}").apply { mkdirs() }
    try {
        val file = File(scratch, "app.apk")
        context.contentResolver.openInputStream(uri)?.use { from -> file.outputStream().use { from.copyTo(it, scratch.usableSpace - SPARE, ::noSpace) } } ?: unreadable()
        openFile(context, file, scratch)
    } catch (error: Throwable) {
        scratch.deleteRecursively()
        throw if (error is java.util.zip.ZipException || error is SecurityException || error is java.io.FileNotFoundException) PackageException(PackageException.Reason.Unreadable) else error
    }
}

private fun openFile(context: Context, file: File, scratch: File): OpenPackage = ZipFile(file).use { zip ->
    if (zip.getEntry("AndroidManifest.xml") != null) {
        return OpenPackage(readInfo(context, file) ?: unreadable(), listOf(Part(file)), scratch = scratch)
    }
    val names = zip.entries().asSequence().map { it.name }.toList()
    // bundletool output has both splits and prebuilt standalones. Only one set can be installed.
    val apks = names.filter { it.endsWith(".apk") }.sorted().let { all ->
        if ("universal.apk" in all) listOf("universal.apk") else all.filter { it.startsWith("splits/") }.ifEmpty { all }
    }
    val dataNames = names.filter { it.endsWith(".obb") && Regex("[A-Za-z0-9_.-]+").matches(it.substringAfterLast('/')) }
    if (apks.size > 1000) unreadable()
    if ((apks + dataNames).sumOf { zip.getEntry(it).size } > scratch.usableSpace - SPARE) noSpace()
    fun unpack(name: String, to: File) = to.also {
        val entry = zip.getEntry(name)
        val size = zip.getInputStream(entry).use { from -> it.outputStream().use { out -> from.copyTo(out, entry.size, ::unreadable) } }
        if (size != entry.size) unreadable()
    }
    var base: AppInfo? = null
    val parts = mutableListOf<Part>()
    apks.forEachIndexed { index, name ->
        val apk = unpack(name, File(scratch, "$index.apk"))
        // Android reads only base APKs this way. The rest are splits.
        val info = readInfo(context, apk)
        when {
            info == null -> parts += Part(apk, abisOf(apk).singleOrNull())
            base == null -> { base = info; parts.add(0, Part(apk)) }
        }
    }
    val info = base ?: unreadable()
    val data = dataNames
        .map { unpack(it, File(scratch, it.substringAfterLast('/'))) }
    OpenPackage(info.copy(abis = info.abis + parts.mapNotNull { it.abi }), parts, data, scratch)
}

fun nameOf(context: Context, uri: Uri): String =
    runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/') ?: "App"

// Names and artwork. Android does the reading and drawing, so every kind of icon comes out right.

private fun readInfo(context: Context, file: File): AppInfo? = readInfo(context, file, abisOf(file)) {}

/**
 * Reads the manifest directly. `getPackageArchiveInfo` gives up on apps too new for this phone, which may suit the TV fine.
 * Returns null for splits. `need` is called with each file inside the APK before it's read.
 */
private fun readInfo(context: Context, file: File, abis: Set<String>, need: (String) -> Unit): AppInfo? {
    val app = ApplicationInfo().apply { packageName = "toss.reading"; sourceDir = file.path; publicSourceDir = file.path }
    val resources = runCatching { context.packageManager.getResourcesForApplication(app) }.getOrNull() ?: return null
    var id = ""
    var minSdk = 1
    var label: String? = null
    var icon = 0
    var banner = 0
    var activityBanner = 0
    var isForTv = false
    try {
        resources.assets.openXmlResourceParser("AndroidManifest.xml").use { xml ->
            // By number, since shrinkers may drop attribute names.
            fun find(attribute: Int) = (0 until xml.attributeCount).firstOrNull { xml.getAttributeNameResource(it) == attribute }
            fun resource(attribute: Int) = find(attribute)?.let { xml.getAttributeResourceValue(it, 0) } ?: 0
            while (xml.next() != XmlPullParser.END_DOCUMENT) {
                if (xml.eventType != XmlPullParser.START_TAG) continue
                when (xml.name) {
                    "manifest" -> {
                        if (xml.getAttributeValue(null, "split") != null) return null
                        id = xml.getAttributeValue(null, "package").orEmpty()
                    }
                    "uses-sdk" -> minSdk = find(android.R.attr.minSdkVersion)?.let { xml.getAttributeIntValue(it, 1) } ?: 1
                    "application" -> {
                        icon = resource(android.R.attr.icon)
                        banner = resource(android.R.attr.banner)
                        label = resource(android.R.attr.label).takeIf { it != 0 }?.let { runCatching { resources.getString(it) }.getOrNull() }
                            ?: find(android.R.attr.label)?.let(xml::getAttributeValue)?.takeIf { !it.startsWith("@") }
                    }
                    "activity" -> if (activityBanner == 0) activityBanner = resource(android.R.attr.banner)
                    "category" -> if (find(android.R.attr.name)?.let(xml::getAttributeValue) == "android.intent.category.LEANBACK_LAUNCHER") isForTv = true
                }
            }
        }
    } catch (_: java.io.IOException) { return null } catch (_: org.xmlpull.v1.XmlPullParserException) { return null }
    if (!isPackageName(id)) return null
    val art = draw(resources, if (activityBanner != 0) activityBanner else banner, need)?.let { artwork(it, true) } ?: draw(resources, icon, need)?.let { artwork(it, false) }
    return AppInfo(id, label?.takeIf { it.isNotBlank() } ?: id, minSdk, abis, isForTv, art)
}

private fun draw(resources: Resources, id: Int, need: (String) -> Unit): Drawable? {
    if (id == 0) return null
    return runCatching { if (gather(resources, id, need, mutableMapOf()) > 50_000) null else resources.getDrawable(id, null) }.getOrNull()
}

private const val ENDLESS = 1_000_000L

/**
 * Finds every file a drawable is made of, and says how many pieces drawing it takes. Android draws a piece again every
 * time it's mentioned, so a few small files that mention each other could keep it busy forever.
 */
private fun gather(resources: Resources, id: Int, need: (String) -> Unit, seen: MutableMap<Int, Long>): Long {
    if (id ushr 24 != 0x7f) return 0
    seen[id]?.let { return it }
    if (seen.size > 2000) return ENDLESS
    // Still being counted, so meeting it again means it contains itself.
    seen[id] = ENDLESS
    var pieces = 1L
    val done = { min(pieces, ENDLESS).also { seen[id] = it } }
    val value = TypedValue()
    runCatching { resources.getValue(id, value, true) }.onFailure { return done() }
    val path = value.string?.toString() ?: return done()
    if (value.type != TypedValue.TYPE_STRING || value.assetCookie == 0 || '/' !in path) return done()
    need(path)
    if (!path.endsWith(".xml")) return done()
    val xml: XmlResourceParser = resources.assets.openXmlResourceParser(value.assetCookie, path)
    xml.use {
        while (it.next() != XmlPullParser.END_DOCUMENT) {
            if (it.eventType != XmlPullParser.START_TAG) continue
            pieces++
            for (i in 0 until it.attributeCount) pieces = min(ENDLESS, pieces + gather(resources, it.getAttributeResourceValue(i, 0), need, seen))
        }
    }
    return done()
}

fun artwork(drawable: Drawable, isBanner: Boolean): Art {
    val raster = (drawable as? BitmapDrawable)?.bitmap
    val width = if (isBanner) (raster?.width ?: 960).coerceIn(320, 1280) else 216
    val height = if (isBanner) (width / (drawable.intrinsicWidth.toFloat() / drawable.intrinsicHeight).let { if (it > 0) it else 16f / 9 }).roundToInt().coerceIn(1, 1280) else 216
    val bitmap = createBitmap(width, height)
    drawable.setBounds(0, 0, width, height)
    drawable.draw(Canvas(bitmap))
    return Art(bitmap.asImageBitmap(), isBanner, vividColor(bitmap))
}

/** The app's strongest color. Votes by hue, then averages only the winner, so two-color icons don't blend into mud. */
fun vividColor(bitmap: Bitmap): Color {
    val side = 24
    val small = bitmap.scale(side, side)
    val pixels = IntArray(side * side).also { small.getPixels(it, 0, side, 0, 0, side, side) }
    val weights = DoubleArray(12)
    val sums = Array(12) { DoubleArray(3) }
    for (pixel in pixels) {
        if (pixel ushr 24 < 128) continue
        val (r, g, b) = listOf(16, 8, 0).map { (pixel shr it and 0xff) / 255.0 }
        val high = maxOf(r, g, b)
        val chroma = high - minOf(r, g, b)
        val sector = when {
            chroma == 0.0 -> 0.0
            high == r -> (g - b) / chroma + 6
            high == g -> (b - r) / chroma + 2
            else -> (r - g) / chroma + 4
        }
        val hue = (sector * 2).roundToInt() % 12
        val weight = chroma * chroma + 0.0005
        weights[hue] += weight
        listOf(r, g, b).forEachIndexed { i, c -> sums[hue][i] += c * weight }
    }
    val best = weights.indices.maxBy { weights[it] }
    if (weights[best] == 0.0) return IdleGlow
    val color = sums[best].map { it / weights[best] }
    val top = max(color.max(), 0.01)
    val (r, g, b) = color.map { min(1.0, it / top * max(top, 0.8)).toFloat() }
    return Color(r, g, b)
}

/**
 * Reads an APK that's somewhere else. Makes an empty file of the same size and fills in only the parts Android asks for:
 * the index, the manifest, the resource table and the artwork.
 */
suspend fun readRemoteInfo(context: Context, local: File, size: Long, fetch: suspend (Long, Int) -> ByteArray): AppInfo = withContext(Dispatchers.IO) {
    RandomAccessFile(local, "rw").use { out ->
        out.setLength(size)
        suspend fun copy(offset: Long, count: Int): ByteBuffer {
            if (offset < 0 || count < 0 || offset + count > size) unreadable()
            val data = if (count == 0) ByteArray(0) else fetch(offset, count)
            out.seek(offset)
            out.write(data)
            return ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        }
        val tailSize = min(size, 65_557).toInt()
        val tail = copy(size - tailSize, tailSize)
        val end = (tailSize - 22 downTo 0).firstOrNull { tail.getInt(it) == 0x06054b50 } ?: unreadable()
        val length = tail.getInt(end + 12)
        if (length !in 0..(64 shl 20)) unreadable()
        val directory = copy(tail.getInt(end + 16).toLong() and 0xffffffff, length)

        class Entry(val header: Long, val packed: Int)
        val entries = HashMap<String, Entry>()
        var at = 0
        while (at + 46 <= length && directory.getInt(at) == 0x02014b50) {
            val nameLength = directory.getShort(at + 28).toInt() and 0xffff
            if (at + 46 + nameLength > length) unreadable()
            entries[String(directory.array(), at + 46, nameLength)] = Entry(directory.getInt(at + 42).toLong() and 0xffffffff, directory.getInt(at + 20))
            at += 46 + nameLength + (directory.getShort(at + 30).toInt() and 0xffff) + (directory.getShort(at + 32).toInt() and 0xffff)
        }
        val present = mutableSetOf<String>()
        suspend fun bring(name: String) {
            val entry = entries[name] ?: return
            if (!present.add(name)) return
            if (entry.packed !in 0..(128 shl 20)) unreadable()
            val header = copy(entry.header, 30)
            copy(entry.header + 30, (header.getShort(26).toInt() and 0xffff) + (header.getShort(28).toInt() and 0xffff) + entry.packed)
        }
        // Android won't open a zip that starts with blanks.
        copy(0, min(size, 30).toInt())
        bring("AndroidManifest.xml")
        bring("resources.arsc")
        val abis = abisIn(entries.keys.asSequence())
        // Android asks for artwork from plain code, so note what's missing, fetch it, and look again.
        repeat(12) {
            val missing = mutableSetOf<String>()
            val info = readInfo(context, local, abis) { path -> if (path !in present && path in entries) missing += path }
            if (missing.isEmpty()) return@withContext info ?: unreadable()
            coroutineContext.ensureActive()
            for (path in missing) bring(path)
        }
        unreadable()
    }
}
