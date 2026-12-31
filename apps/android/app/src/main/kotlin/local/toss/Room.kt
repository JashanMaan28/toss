package local.toss

import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch

/** An app between the shelf and the TV. While held it follows the finger exactly. Once let go, springs take over. */
@Stable
class Flight(val app: PhoneApp, val home: Rect) {
    var center by mutableStateOf(home.center)
    var grow by mutableFloatStateOf(0f)
    var alpha by mutableFloatStateOf(1f)
    var isHeld by mutableStateOf(false)
    var item: Item? = null
    var job: Job? = null
}

@Stable
class Tosser(private val model: Model, private val scope: CoroutineScope, private val haptics: HapticFeedback, private val isCalm: Boolean) {
    val flights = mutableStateListOf<Flight>()
    /** The last item that reached the screen, so its art can stay there without fading in again. */
    var landed by mutableStateOf<Item?>(null)
    var slot = Rect.Zero
    var tv = Rect.Zero
    var isAiming by mutableStateOf(false); private set

    fun pickUp(app: PhoneApp, home: Rect): Flight {
        // Catches it if it's still on its way back.
        val flight = flights.firstOrNull { it.app === app && it.item == null } ?: Flight(app, home).also { flights += it }
        flight.job?.cancel()
        flight.isHeld = true
        flight.job = scope.launch { animate(flight.grow, 0.12f, animationSpec = Motion.land()) { value, _ -> if (flight.isHeld && flight.grow < 0.12f) flight.grow = value } }
        haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        return flight
    }

    fun move(flight: Flight, by: Offset) {
        flight.center += by
        // Turns from an icon into a TV tile on the way up.
        val travelled = (flight.home.center.y - flight.center.y) / (flight.home.center.y - slot.center.y).coerceAtLeast(1f)
        flight.grow = max(flight.grow.coerceAtMost(0.12f), travelled.coerceIn(0f, 1f))
        val isOver = flight.center.y < tv.bottom
        if (isOver != isAiming) {
            isAiming = isOver
            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
        }
    }

    fun release(flight: Flight, velocity: Velocity) {
        flight.isHeld = false
        isAiming = false
        // Where the throw is heading, not where the finger stopped.
        val end = flight.center.y + velocity.y * 0.25f
        if (end < tv.bottom && velocity.y < 400) toss(flight, velocity) else goBack(flight, velocity)
    }

    fun toss(app: PhoneApp, home: Rect) {
        if (flights.any { it.app === app }) return
        toss(Flight(app, home).also { flights += it }, Velocity.Zero)
    }

    private fun toss(flight: Flight, velocity: Velocity) {
        val item = Item(flight.app.name, flight.app.art, appId = flight.app.id)
        flight.item = item
        flight.job?.cancel()
        flight.job = scope.launch {
            if (!isCalm) fly(flight, slot.center, 1f, velocity, 0.8f) else flight.center = slot.center
            if (model.install?.item === item || model.waiting === item) landed = item
            // Something else is on screen. This one waits its turn.
            else animate(1f, 0f, animationSpec = Motion.swap()) { value, _ -> flight.alpha = value }
            flights -= flight
        }
        model.add(item)
    }

    private fun goBack(flight: Flight, velocity: Velocity) {
        flight.job?.cancel()
        flight.job = scope.launch {
            if (!isCalm) fly(flight, flight.home.center, 0f, velocity, 0.82f)
            flights -= flight
        }
    }

    /** Separate springs per axis bend the path into an arc. */
    private suspend fun fly(flight: Flight, to: Offset, grow: Float, velocity: Velocity, bounce: Float) = coroutineScope {
        val near = 0.5f
        joinAll(
            launch { animate(flight.center.x, to.x, velocity.x, spring(0.9f, 170f, near)) { value, _ -> flight.center = flight.center.copy(x = value) } },
            launch { animate(flight.center.y, to.y, velocity.y, spring(bounce, 210f, near)) { value, _ -> flight.center = flight.center.copy(y = value) } },
            launch { animate(flight.grow, grow, animationSpec = spring(1f, 220f, 0.005f)) { value, _ -> flight.grow = value } },
        )
    }
}

@Composable
fun Room(model: Model, chooseFile: () -> Unit) {
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val isCalm = LocalCalm.current
    val tosser = remember(isCalm) { Tosser(model, scope, haptics, isCalm) }
    var isShowingSettings by remember { mutableStateOf(false) }
    var isAskingAddress by remember { mutableStateOf(false) }
    val install = model.install
    val insets = WindowInsets.safeDrawing.asPaddingValues()
    BackHandler(isShowingSettings) { isShowingSettings = false }
    BackHandler(model.isShowingHelp) { model.showHelp(false) }
    LaunchedEffect(install?.stage == Install.Stage.Done) { if (model.install?.stage == Install.Stage.Done) haptics.performHapticFeedback(HapticFeedbackType.Confirm) }

    val art = model.launching?.info?.art ?: install?.art
    val tint by animateColorAsState(art?.tint ?: IdleGlow, Motion.glow(), label = "tint")
    val level by animateFloatAsState(
        when {
            tosser.isAiming || model.launching != null -> 0.85f
            install == null -> if (model.link == Link.Ready) 0.45f else 0.28f
            install.stage == Install.Stage.Failed -> 0.2f
            install.stage == Install.Stage.Done -> 1f
            install.stage == Install.Stage.Clean -> 0.6f
            else -> 0.25f + 0.6f * install.progress
        }, Motion.glow(), label = "glow")

    BoxWithConstraints(Modifier.fillMaxSize().background(palette.wall)) {
        val density = LocalDensity.current
        val top = insets.calculateTopPadding() + 60.dp
        val tvWidth = minOf(maxWidth - 28.dp, (maxHeight * 0.42f) * 16 / 9, 680.dp)
        val tvHeight = tvWidth * 9 / 16
        val left = (maxWidth - tvWidth) / 2
        val floor = top + tvHeight + 11.dp
        val unit = tvWidth / 380
        val slotLeft = left + 4.dp + unit * 20
        val slotTop = top + 4.dp + unit * 20
        val slotSize = androidx.compose.ui.unit.DpSize(unit * 120, unit * 67.5f)
        SideEffect {
            with(density) {
                tosser.tv = Rect(Offset(left.toPx(), top.toPx()), Size(tvWidth.toPx(), tvHeight.toPx()))
                tosser.slot = Rect(Offset(slotLeft.toPx(), slotTop.toPx()), Size(slotSize.width.toPx(), slotSize.height.toPx()))
            }
        }

        Glow({ tint }, { level }, Modifier.offset(left, top).size(tvWidth, tvHeight))
        Television(model, tosser.isAiming, unit, { tint }, Modifier.offset(left, top).size(tvWidth, tvHeight))

        // The front of the shelf, catching the TV's light.
        Box(Modifier.offset(y = floor).fillMaxWidth().height((maxHeight - floor).coerceAtLeast(0.dp)).background(palette.shelf)) {
            Box(Modifier.fillMaxWidth().height(1.dp).background(palette.shelfEdge))
            Canvas(Modifier.fillMaxWidth().height(1.dp)) { drawRect(Brush.horizontalGradient(listOf(Color.Transparent, tint, Color.Transparent)), alpha = level) }
            Shelf(model, tosser, isShowingSettings, chooseFile, { isAskingAddress = true }, { isShowingSettings = false }, insets.calculateBottomPadding())
        }

        val hasFlight = install != null && tosser.flights.any { it.item === install.item }
        val waiting = model.waiting
        val showsSlot = !model.isShowingHelp && model.guide == null && (model.link == Link.Ready || waiting == null && tosser.isAiming) && model.launching == null && (install == null || tosser.isAiming)
        val slotAlpha by animateFloatAsState(if (showsSlot) 1f else 0f, Motion.swap(), label = "slot")
        Slot(tosser.isAiming, unit.value, Modifier.offset(slotLeft, slotTop).size(slotSize.width, slotSize.height).graphicsLayer { alpha = slotAlpha })
        if (install != null && !hasFlight && model.launching == null && !model.isShowingHelp) {
            androidx.compose.runtime.key(install.key) {
                val fade = remember { Animatable(if (tosser.landed === install.item) 1f else 0f) }
                LaunchedEffect(Unit) { fade.animateTo(1f, Motion.swap()) }
                TileArt(install.art, install.name, Modifier.offset(slotLeft, slotTop).size(slotSize.width, slotSize.height)
                    .graphicsLayer { alpha = fade.value * if (tosser.isAiming) 0f else 1f }
                    .shadow(6.dp, RoundedCornerShape(unit * 7)).clip(RoundedCornerShape(unit * 7)).scanning(install.stage == Install.Stage.Scanning))
            }
        }

        if (waiting != null && tosser.flights.none { it.item === waiting }) {
            androidx.compose.runtime.key(waiting) {
                val fade = remember { Animatable(if (tosser.landed === waiting) 1f else 0f) }
                LaunchedEffect(Unit) { fade.animateTo(0.5f, Motion.swap()) }
                TileArt(waiting.art, waiting.name, Modifier.offset(slotLeft, slotTop).size(slotSize.width, slotSize.height).graphicsLayer { alpha = fade.value }.clip(RoundedCornerShape(unit * 7)))
            }
        }

        Header(model, isShowingSettings, { model.showHelp(false); isShowingSettings = !isShowingSettings }, { isAskingAddress = true }, Modifier.padding(top = insets.calculateTopPadding() + 6.dp))
        for (flight in tosser.flights) Flying(flight, tosser, model)
    }
    if (model.offered.isNotEmpty()) {
        val name = model.offered.singleOrNull()?.name ?: "${model.offered.size} apps"
        Question("Install $name?", "Another app shared this. It installs on your TV.", { model.answer(false) }) {
            Pill("Cancel") { model.answer(false) }
            Pill("Install", Weight.Main) { model.answer(true) }
        }
    }
    if (isAskingAddress) AddressDialog(model) { isAskingAddress = false }
}

@Composable
private fun Flying(flight: Flight, tosser: Tosser, model: Model) {
    val lift by animateFloatAsState(if (flight.isHeld) 1.1f else 1f, Motion.land(), label = "lift")
    // Once Android has read the app, its banner takes over from the icon.
    val art = model.install?.takeIf { it.item === flight.item }?.art ?: flight.app.art
    TileArt(art, flight.app.name, Modifier.layout { measurable, _ ->
        val grow = flight.grow.coerceIn(0f, 1.1f)
        val width = flight.home.width + (tosser.slot.width - flight.home.width) * grow
        val height = flight.home.height + (tosser.slot.height - flight.home.height) * grow
        val placeable = measurable.measure(Constraints.fixed(width.roundToInt(), height.roundToInt()))
        layout(0, 0) {
            placeable.placeWithLayer((flight.center.x - width / 2).roundToInt(), (flight.center.y - height / 2).roundToInt()) {
                alpha = flight.alpha
                scaleX = lift
                scaleY = lift
                val away = 1 - flight.grow.coerceIn(0f, 1f)
                rotationZ = ((flight.center.x - tosser.slot.center.x) / 40.dp.toPx()).coerceIn(-9f, 9f) * away * (1 - away) * 4
                shadowElevation = if (grow > 0.2f) 10.dp.toPx() else 0f
                shape = RoundedCornerShape(size.height * 0.1f)
                clip = grow > 0.2f
            }
        }
    }) { flight.grow }
}

/** Light on the wall behind the TV. Takes the app's color and brightens as it installs. */
@Composable
private fun Glow(tint: () -> Color, level: () -> Float, modifier: Modifier) {
    val glow = remember { softRectangle() }
    Canvas(modifier) {
        val spread = 90.dp.roundToPx()
        drawImage(glow, dstOffset = IntOffset(-spread, -spread), dstSize = IntSize(size.width.roundToInt() + 2 * spread, size.height.roundToInt() + 2 * spread), alpha = (level() * 0.95f).coerceAtMost(1f), colorFilter = ColorFilter.tint(tint()), filterQuality = FilterQuality.High)
    }
}

/** Blurred once into a small image. Live blur is slow, and missing before Android 12. */
private fun softRectangle(): ImageBitmap {
    val width = 140
    val height = 98
    val edge = 24f
    val pixels = IntArray(width * height) { i ->
        val x = abs(i % width + 0.5f - width / 2f) - (width / 2f - edge)
        val y = abs(i / width + 0.5f - height / 2f) - (height / 2f - edge)
        val distance = hypot(max(x, 0f), max(y, 0f)) + min(max(x, y), 0f)
        val near = (1 - distance / edge).coerceIn(0f, 1f)
        val alpha = near * near * (3 - 2 * near) * (0.35f + 0.65f * near)
        (alpha * 255).roundToInt() shl 24 or 0xffffff
    }
    return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888).asImageBitmap()
}

@Composable
private fun Television(model: Model, isAiming: Boolean, unit: androidx.compose.ui.unit.Dp, tint: () -> Color, modifier: Modifier) {
    val scale by animateFloatAsState(if (isAiming) 1.02f else 1f, Motion.land(), label = "tv")
    val glass = RoundedCornerShape(7.dp)
    val frame = RoundedCornerShape(11.dp)
    Box(modifier.graphicsLayer { scaleX = scale; scaleY = scale; transformOrigin = TransformOrigin(0.5f, 1f) }) {
        Canvas(Modifier.fillMaxSize()) {
            for ((x, lean) in listOf(0.17f to -7.dp.toPx(), 0.83f to 7.dp.toPx())) drawPath(Path().apply {
                val foot = size.height + 11.dp.toPx()
                moveTo(size.width * x - 2.5.dp.toPx(), size.height - 2)
                lineTo(size.width * x + 2.5.dp.toPx(), size.height - 2)
                lineTo(size.width * x + lean + 1.5.dp.toPx(), foot)
                lineTo(size.width * x + lean - 1.5.dp.toPx(), foot)
                close()
            }, Bezel)
        }
        Box(Modifier.fillMaxSize().shadow(14.dp, frame).background(Bezel, frame)
            .border(1.dp, Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.28f), Color.White.copy(alpha = 0.06f))), frame).padding(4.dp).clip(glass).background(ScreenColor)) {
            val strength by animateFloatAsState(if (model.install != null || isAiming) 0.42f else 0.24f, Motion.glow(), label = "screen")
            Canvas(Modifier.fillMaxSize()) {
                drawRect(Brush.radialGradient(listOf(tint(), Color.Transparent), Offset(size.width, 0f), size.width * 0.84f), alpha = strength)
            }
            Screen(model, isAiming, unit.value)
        }
    }
}

/** Where a tossed app will land. */
@Composable
private fun Slot(isActive: Boolean, unit: Float, modifier: Modifier) {
    val active by animateFloatAsState(if (isActive) 1f else 0f, Motion.land(), label = "aim")
    val shape = RoundedCornerShape((unit * 7).dp)
    Box(modifier.background(ScreenInk.copy(alpha = 0.05f + 0.09f * active.coerceIn(0f, 1f)), shape)
        .border((1 + active.coerceIn(0f, 1f)).dp, ScreenInk.copy(alpha = 0.16f + 0.59f * active.coerceIn(0f, 1f)), shape), Alignment.Center) {
        Image(painterResource(R.drawable.ic_up), null, Modifier.size((unit * 24).dp).graphicsLayer { translationY = -4.dp.toPx() * active },
            alpha = 0.45f + 0.5f * active.coerceIn(0f, 1f), colorFilter = ColorFilter.tint(ScreenInk))
    }
}

/** A line of light passing back and forth over an app while it's scanned. */
@Composable
private fun Modifier.scanning(isOn: Boolean): Modifier {
    if (!isOn) return this
    if (LocalCalm.current) return drawWithContent { drawContent(); drawRect(Color.White, alpha = 0.12f) }
    val across by rememberInfiniteTransition("scan").animateFloat(-0.2f, 1.2f, infiniteRepeatable(tween(1300), RepeatMode.Reverse), "beam")
    return drawWithContent {
        drawContent()
        val x = size.width * across
        val half = size.width * 0.2f
        drawRect(Brush.horizontalGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.28f), Color.Transparent), x - half, x + half))
        drawRect(Color.White, Offset(x, 0f), Size(1.5.dp.toPx(), size.height), alpha = 0.9f)
    }
}

@Composable
private fun Header(model: Model, isShowingSettings: Boolean, onSettings: () -> Unit, askAddress: () -> Unit, modifier: Modifier) {
    var isOpen by remember { mutableStateOf(false) }
    val turn by animateFloatAsState(if (isShowingSettings) 60f else 0f, Motion.land(), label = "gear")
    Box(modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        Box(Modifier.align(Alignment.Center)) {
            val isReady = model.link == Link.Ready
            val name = if (model.selectedId == null) "Choose TV" else model.tvName
            Box(Modifier.height(48.dp).widthIn(max = if (model.updates.ready != null) 170.dp else 250.dp).pressable(onClick = { isOpen = true }).semantics { contentDescription = "TV: $name, ${if (isReady) "connected" else "not connected"}" }, Alignment.Center) {
                Row(Modifier.height(38.dp).clip(CircleShape).background(palette.chip).padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    val dot by animateColorAsState(if (isReady) Connected else palette.quietInk.copy(alpha = 0.6f), Motion.swap(), label = "dot")
                    Box(Modifier.size(7.dp).background(dot, CircleShape))
                    Label(name, Modifier.padding(horizontal = 9.dp).weight(1f, fill = false), size = 14.sp, weight = FontWeight.SemiBold, lines = 1)
                    Image(painterResource(R.drawable.ic_down), null, Modifier.size(13.dp), colorFilter = ColorFilter.tint(palette.quietInk))
                }
            }
            if (isOpen) TvMenu(model, askAddress) { isOpen = false }
        }
        AnimatedVisibility(model.updates.ready != null && !model.isBusy, Modifier.align(Alignment.CenterStart), fadeIn(Motion.swap()), fadeOut(Motion.swap())) {
            Box(Modifier.height(48.dp).pressable { model.updates.install() }, Alignment.Center) {
                Box(Modifier.height(38.dp).clip(CircleShape).background(palette.chip).padding(horizontal = 14.dp), Alignment.Center) { Label("Update", size = 14.sp, weight = FontWeight.SemiBold, lines = 1) }
            }
        }
        IconButton(R.drawable.ic_gear, "Settings", Modifier.align(Alignment.CenterEnd), background = palette.chip, turn = turn, onClick = onSettings)
    }
}
