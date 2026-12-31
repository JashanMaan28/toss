package local.toss

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.core.content.IntentCompat

class MainActivity : ComponentActivity() {
    private val model by lazy { (application as TossApp).model }
    private val picker = registerForActivityResult(PickFiles()) { model.add(it) }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // Reopening from Recents repeats the last intent.
        if (state == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) take(intent)
        val isCalm = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        setContent {
            val isDark = when (model.look) {
                Look.System -> isSystemInDarkTheme()
                Look.Light -> false
                Look.Dark -> true
            }
            LaunchedEffect(isDark) {
                val bars = if (isDark) SystemBarStyle.dark(0) else SystemBarStyle.light(0, 0)
                enableEdgeToEdge(bars, bars)
            }
            CompositionLocalProvider(LocalPalette provides remember(isDark) { Palette(isDark) }, LocalCalm provides isCalm) {
                // Bundles have no type of their own, so Android can't filter for them.
                Room(model) { picker.launch(arrayOf("*/*")) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onStart() { super.onStart(); model.isStepAside = false; model.onVisible(true) }
    /** Everything Toss opens goes through here, the file picker and web pages included. */
    override fun startActivityForResult(intent: Intent, requestCode: Int, options: Bundle?) {
        model.isStepAside = true
        @Suppress("DEPRECATION") super.startActivityForResult(intent, requestCode, options)
    }
    override fun onStop() { super.onStop(); model.onVisible(false) }

    /** Files opened with Toss or shared to it. */
    private fun take(intent: Intent) {
        val files: List<Uri> = when (intent.action) {
            Intent.ACTION_VIEW -> listOfNotNull(intent.data)
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            else -> emptyList()
        }
        // Only what other apps chose to share, never a path into Toss's own files.
        model.offer(files.filter { it.scheme == "content" && it.authority?.startsWith(packageName) != true })
    }
}

/** Starts in Downloads. The picker's own start page hides APKs. */
private class PickFiles : ActivityResultContracts.OpenMultipleDocuments() {
    override fun createIntent(context: Context, input: Array<String>) = super.createIntent(context, input)
        .putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Download"))
}
