package local.toss

import android.text.format.Formatter
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.max

private sealed interface Page {
    data object Aiming : Page
    data object Help : Page
    data class Guide(val step: Model.Guide) : Page
    data class Launching(val app: TvApp) : Page
    data class Working(val key: Long) : Page
    data class Ended(val install: Install) : Page
    data class Waiting(val link: Link, val tv: String?) : Page
}

/** What's on the TV. The buttons live on the shelf, within reach of a thumb. */
@Composable
fun Screen(model: Model, isAiming: Boolean, unit: Float) {
    val install = model.install
    val page = when {
        isAiming -> Page.Aiming
        model.isShowingHelp -> Page.Help
        model.launching != null -> Page.Launching(model.launching!!)
        install == null && model.guide != null -> Page.Guide(model.guide!!)
        install == null -> Page.Waiting(model.link, model.selectedId)
        install.isWorking -> Page.Working(install.key)
        else -> Page.Ended(install)
    }
    // The TV can't grow with very large text, so neither can its words. The headline is also read aloud.
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density * unit, density.fontScale.coerceAtMost(1.15f))) {
        AnimatedContent(page, Modifier.fillMaxSize(), {
            ContentTransform(
                fadeIn(tween(240, 40)) + slideInVertically(tween(300, 40)) { it / 14 },
                fadeOut(tween(130)) + slideOutVertically(tween(130)) { -it / 18 }, sizeTransform = null)
        }, label = "page") { shown ->
            if (shown is Page.Launching) TileArt(shown.app.info?.art, shown.app.name, Modifier.fillMaxSize().semantics { contentDescription = "Opening ${shown.app.name}" })
            else Column(Modifier.fillMaxSize().padding(20.dp), Arrangement.Bottom) {
                when (shown) {
                    Page.Aiming -> Words("Let go to install")
                    Page.Help -> model.checkup.let { Words(it.title, it.detail) }
                    is Page.Guide -> if (shown.step == Model.Guide.Welcome) Words("What’s your TV?", "Setup happens once. Toss shows you how.") else Words("Turn on debugging", "Do this once, on your TV.")
                    is Page.Working -> model.install?.takeIf { it.key == shown.key }?.let { Working(model, it) }
                    is Page.Ended -> Ended(model, shown.install)
                    is Page.Waiting -> Waiting(model, shown.link)
                }
            }
        }
        StepBars(if (isAiming) null else model.setupStep)
    }
}

/** How far along setup is. */
@Composable
private fun StepBars(step: Int?) {
    val opacity by animateFloatAsState(if (step == null) 0f else 1f, Motion.swap(), label = "steps")
    if (step == null && opacity == 0f) return
    Row(Modifier.padding(20.dp).graphicsLayer { alpha = opacity }.semantics { if (step != null) contentDescription = "Step $step of 3" }, Arrangement.spacedBy(5.dp)) {
        for (i in 1..3) {
            val fill by animateFloatAsState(if (step != null && i <= step) 1f else 0f, tween(400), label = "step")
            Canvas(Modifier.size(30.dp, 4.dp)) {
                val round = CornerRadius(size.height / 2)
                drawRoundRect(ScreenInk, cornerRadius = round, alpha = 0.18f)
                if (fill > 0) drawRoundRect(ScreenInk, size = Size(max(size.height, size.width * fill), size.height), cornerRadius = round)
            }
        }
    }
}

@Composable
private fun Words(title: String, detail: String? = null, isWaiting: Boolean = false) {
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, verticalAlignment = Alignment.Bottom) {
        Column(Modifier.weight(1f)) {
            Headline(title, color = ScreenInk, size = 24f)
            if (detail != null) Label(detail, Modifier.padding(top = 4.dp), ScreenQuiet, 14.sp, lines = 2)
        }
        if (isWaiting) Spinner(Modifier.padding(start = 16.dp, bottom = 3.dp))
    }
}

@Composable
private fun Waiting(model: Model, link: Link) {
    val next = model.queue.firstOrNull()?.name
    when (link) {
        Link.Searching -> Words("Looking for your TV", "Turn it on and use the same Wi-Fi as this phone.", true)
        Link.Choose -> Words("Choose your TV")
        Link.Connecting -> Words("Connecting", if (next != null) "$next installs once you’re connected." else model.tvName, true)
        Link.Asleep -> Words("Turn on your TV", "${model.tvName} isn’t answering. If it’s on, check debugging is too.", true)
        Link.Moved -> Words("Did your TV move?", "${model.tvName} is now at ${model.moved}. Check that address in your TV’s network settings.")
        Link.Approve -> Words("Check your TV", "Tick Always allow, then choose ${if (model.kind == TvPlace.Kind.Fire) "OK" else "Allow"}.", true)
        Link.Setup -> Words("Turn on debugging", if (next != null) "$next installs once you’re connected." else "Do this once, on your TV. Toss connects by itself after.", true)
        Link.Ready -> Words("Toss an app", "Flick one up, or tap it.")
    }
}

@Composable
private fun Working(model: Model, install: Install) {
    val context = LocalContext.current
    fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
    val stage = install.stage
    val status = when (stage) {
        Install.Stage.Scanning -> "Checking for malware"
        is Install.Stage.Sending -> "${size(stage.sent)} of ${size(stage.total)}" + if (model.queue.isNotEmpty()) ", ${model.queue.size} more after this" else ""
        // Done is only seen for a moment, as this fades out.
        Install.Stage.Finishing, Install.Stage.Done -> "Installing. Your TV may ask you to confirm."
        else -> "Opening"
    }
    Headline(install.name, color = ScreenInk, size = 24f)
    Label(status, Modifier.padding(top = 4.dp, bottom = 13.dp), ScreenQuiet, 14.sp, lines = 1)
    val isMeasured = stage != Install.Stage.Reading && stage != Install.Stage.Scanning
    Scrubber(install.progress.takeIf { isMeasured }, stage == Install.Stage.Finishing || stage == Install.Stage.Done)
}

@Composable
private fun Ended(model: Model, install: Install) {
    if (install.stage == Install.Stage.Clean) return Words("No malware found", "Install ${install.name} on your TV?")
    val problem = install.problem
    if (problem != null) return Words(problem.title, problem.detail)
    val isHidden = install.info?.isForTv == false && model.kind != TvPlace.Kind.Fire
    Words("${install.name} is on your TV", if (isHidden) "Made for phones, so your TV may hide it. Open it from here." else null)
}

/** Install progress, drawn like a video's. Null while there's nothing to measure. */
@Composable
private fun Scrubber(progress: Float?, isWorking: Boolean) {
    val shown by animateFloatAsState(progress ?: 0f, tween(160, easing = LinearEasing), label = "progress")
    val across = if (progress == null && !LocalCalm.current) rememberInfiniteTransition("unknown").animateFloat(0f, 0.7f, infiniteRepeatable(tween(1100), RepeatMode.Reverse), "slide").value else null
    val pulse = if (isWorking && !LocalCalm.current) rememberInfiniteTransition("working").animateFloat(1f, 0.45f, infiniteRepeatable(tween(800), RepeatMode.Reverse), "pulse").value else 1f
    Canvas(Modifier.fillMaxWidth().height(5.dp).semantics { progressBarRangeInfo = progress?.let { ProgressBarRangeInfo(it, 0f..1f) } ?: ProgressBarRangeInfo.Indeterminate }) {
        val round = CornerRadius(size.height / 2)
        drawRoundRect(ScreenInk, cornerRadius = round, alpha = 0.18f)
        if (across != null) drawRoundRect(ScreenInk, Offset(size.width * across, 0f), Size(size.width * 0.3f, size.height), round)
        else if (progress == null) drawRoundRect(ScreenInk, cornerRadius = round, alpha = 0.3f)
        else if (shown > 0) drawRoundRect(ScreenInk, size = Size(max(size.height, size.width * shown), size.height), cornerRadius = round, alpha = pulse)
    }
}

@Composable
fun Spinner(modifier: Modifier = Modifier) {
    val turn by rememberInfiniteTransition("wait").animateFloat(0f, 360f, infiniteRepeatable(tween(800, easing = LinearEasing)), "turn")
    Canvas(modifier.size(17.dp).semantics { contentDescription = "Waiting" }) {
        val line = Stroke(2.2.dp.toPx(), cap = StrokeCap.Round)
        drawArc(ScreenInk, 0f, 360f, false, alpha = 0.2f, style = line)
        drawArc(ScreenInk, turn, 80f, false, style = line)
    }
}
