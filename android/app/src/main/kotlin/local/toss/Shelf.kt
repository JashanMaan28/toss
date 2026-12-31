package local.toss

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitVerticalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyHorizontalGrid
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

private enum class Panel { Settings, Help, Welcome, Setup, Choose, Search, Moved, Apps }

@Composable
fun Shelf(model: Model, tosser: Tosser, isShowingSettings: Boolean, chooseFile: () -> Unit, askAddress: () -> Unit, closeSettings: () -> Unit, bottom: Dp) {
    val panel = when {
        model.isShowingHelp -> Panel.Help
        isShowingSettings -> Panel.Settings
        model.guide == Model.Guide.Welcome -> Panel.Welcome
        model.guide == Model.Guide.Debugging -> Panel.Setup
        model.link == Link.Ready -> Panel.Apps
        model.link == Link.Setup -> Panel.Setup
        model.link == Link.Choose -> Panel.Choose
        model.link == Link.Searching -> Panel.Search
        model.link == Link.Moved -> Panel.Moved
        // Anything tossed before the TV is ready waits for it.
        else -> Panel.Apps
    }
    var showsTv by rememberSaveable { mutableStateOf(false) }
    AnimatedContent(panel, Modifier.fillMaxSize(), { fadeIn(tween(220, 60)) togetherWith fadeOut(tween(120)) }, label = "panel") { shown ->
        val padding = PaddingValues(start = 20.dp, top = 14.dp, end = 20.dp, bottom = bottom + 16.dp)
        when (shown) {
            Panel.Settings -> SettingsPanel(model, closeSettings, padding)
            Panel.Help -> HelpPanel(model, askAddress, padding)
            Panel.Welcome -> Column(Modifier.verticalScroll(rememberScrollState()).padding(padding), Arrangement.spacedBy(10.dp)) {
                Card("Fire TV") { model.choose(isAndroid = false) }
                Card("Google TV or Android TV") { model.choose(isAndroid = true) }
                Pill("Already set up", onClick = model::finishGuide)
            }
            Panel.Setup -> SetupPanel(model, padding)
            Panel.Choose -> Column(Modifier.verticalScroll(rememberScrollState()).padding(padding), Arrangement.spacedBy(10.dp)) {
                for (tv in model.tvs) Card(tv.name) { model.select(tv) }
                Pill("Not listed?") { model.showHelp(true) }
            }
            Panel.Search -> Row(Modifier.padding(padding), Arrangement.spacedBy(8.dp)) {
                Pill("Enter address", onClick = askAddress)
                Pill("Not working?") { model.showHelp(true) }
            }
            Panel.Moved -> {
                // The address that was on screen when this appeared, so the answer is about that one.
                val address = model.moved
                Row(Modifier.padding(padding), Arrangement.spacedBy(8.dp)) {
                    Pill("Connect", Weight.Main) { model.confirmMove(address) }
                    Pill("Not working?") { model.showHelp(true) }
                }
            }
            Panel.Apps -> Column {
                Actions(model, showsTv, { showsTv = it }, chooseFile)
                AnimatedContent(showsTv, Modifier.weight(1f).fillMaxWidth(), { fadeIn(tween(200, 40)) togetherWith fadeOut(tween(100)) }, label = "tab") { isTv ->
                    if (isTv) TvApps(model, bottom) else PhoneApps(model, tosser, bottom)
                }
            }
        }
    }
}

@Composable
private fun Card(name: String, onClick: () -> Unit) {
    Box(Modifier.fillMaxWidth().pressable(scale = 0.98f, onClick = onClick).clip(RoundedCornerShape(16.dp)).background(palette.fill).padding(18.dp)) {
        Label(name, size = 16.sp, weight = FontWeight.SemiBold, lines = 1)
    }
}

/** The row under the thumb. Shows whatever can be done right now. */
@Composable
private fun Actions(model: Model, showsTv: Boolean, onTab: (Boolean) -> Unit, chooseFile: () -> Unit) {
    val install = model.install?.takeIf { model.launching == null }
    AnimatedContent(install?.takeIf { !it.isWorking }, Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, end = 16.dp), { fadeIn(tween(200, 50)) togetherWith fadeOut(tween(110)) }, label = "actions") { ended ->
        Row(Modifier.fillMaxWidth().height(52.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            val problem = ended?.problem
            when {
                problem != null -> {
                    problem.fix?.let { Pill(it.label, Weight.Main, onClick = model::fix) }
                    Pill("Dismiss", if (problem.fix == null) Weight.Main else Weight.Quiet, onClick = model::dismiss)
                    if (problem.canContinue) Pill("Continue anyway", onClick = model::proceed)
                }
                ended?.stage == Install.Stage.Clean -> {
                    Pill("Install", Weight.Main, onClick = model::proceed)
                    Pill("Cancel", onClick = model::cancel)
                }
                ended != null -> {
                    Pill("Open on TV", Weight.Main) { ended.info?.let { model.open(it.id) } }
                    Pill("Done", onClick = model::dismiss)
                }
                else -> {
                    Tabs(listOf("Phone", "TV"), if (showsTv) 1 else 0) { onTab(it == 1) }
                    Spacer(Modifier.weight(1f))
                    when {
                        install != null || model.waiting != null -> Pill("Cancel", onClick = model::cancel)
                        model.link == Link.Asleep || model.link == Link.Approve -> Pill("Not working?") { model.showHelp(true) }
                        else -> Pill("Choose file", onClick = chooseFile)
                    }
                }
            }
        }
    }
}

@Composable
fun Tabs(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    Row(Modifier.clip(CircleShape).background(palette.fill).padding(3.dp).selectableGroup()) {
        labels.forEachIndexed { index, label ->
            val isOn = index == selected
            val back by animateColorAsState(if (isOn) palette.chosen else palette.chosen.copy(alpha = 0f), tween(180), label = "tab")
            val front by animateColorAsState(if (isOn) palette.ink else palette.quietInk, tween(180), label = "tab text")
            Box(Modifier.height(36.dp).clip(CircleShape).background(back).selectable(isOn, remember { MutableInteractionSource() }, null, role = Role.Tab) { onSelect(index) }.padding(horizontal = 13.dp), Alignment.Center) {
                Label(label, color = front, size = 14.sp, weight = FontWeight.SemiBold, lines = 1)
            }
        }
    }
}

/** Scrolls sideways, so a flick up is always a toss. */
@Composable
private fun PhoneApps(model: Model, tosser: Tosser, bottom: Dp) {
    val apps = model.phoneApps
    if (apps.isNullOrEmpty()) return Label(if (apps == null) "Loading" else "Choose an APK file, or share one to Toss.", Modifier.padding(20.dp), palette.quietInk)
    BoxWithConstraints(Modifier.fillMaxSize()) {
        // Fills across before down when there are only a few.
        val across = (maxWidth / 86.dp).toInt().coerceAtLeast(1)
        val rows = ((maxHeight - bottom - 16.dp) / 104.dp).toInt().coerceIn(1, 6).coerceAtMost((apps.size + across - 1) / across)
        LazyHorizontalGrid(GridCells.Fixed(rows), Modifier.height(104.dp * rows + 16.dp).fillMaxWidth(), contentPadding = PaddingValues(start = 12.dp, top = 12.dp, end = 12.dp, bottom = 4.dp)) {
            items(apps, key = { it.id }) { PhoneTile(it, tosser) }
        }
    }
}

@Composable
private fun PhoneTile(app: PhoneApp, tosser: Tosser) {
    var bounds by remember { mutableStateOf(Rect.Zero) }
    val touches = remember { MutableInteractionSource() }
    val isPressed by touches.collectIsPressedAsState()
    val isAway = tosser.flights.any { it.app === app && it.item == null }
    val scale by animateFloatAsState(if (isPressed) 0.93f else 1f, Motion.press(), label = "press")
    Column(
        Modifier.width(86.dp).height(104.dp)
            .clickable(touches, null, onClickLabel = "Install on TV") { tosser.toss(app, bounds) }
            .pointerInput(app, tosser) {
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    val velocity = VelocityTracker()
                    velocity.addPointerInputChange(down)
                    val start = awaitVerticalTouchSlopOrCancellation(down.id) { change, _ -> change.consume() } ?: return@awaitEachGesture
                    val flight = tosser.pickUp(app, bounds)
                    // Starts where the finger first touched, so nothing jumps.
                    tosser.move(flight, start.position - down.position)
                    val isFinished = drag(start.id) { change ->
                        velocity.addPointerInputChange(change)
                        tosser.move(flight, change.positionChange())
                        change.consume()
                    }
                    tosser.release(flight, if (isFinished) velocity.calculateVelocity() else Velocity(0f, 1000f))
                }
            },
        Arrangement.Top, Alignment.CenterHorizontally) {
        Image(app.art.image, null, Modifier.size(58.dp).onGloballyPositioned { bounds = it.boundsInRoot() }.graphicsLayer { scaleX = scale; scaleY = scale; alpha = if (isAway) 0f else 1f })
        Label(app.name, Modifier.padding(horizontal = 4.dp, vertical = 7.dp), size = 12.sp, lines = 1, align = TextAlign.Center)
    }
}

@Composable
private fun TvApps(model: Model, bottom: Dp) {
    val apps = model.apps
    var toRemove by remember { mutableStateOf<TvApp?>(null) }
    if (apps.isNullOrEmpty()) return Label(if (model.link != Link.Ready) "Your TV’s apps show up once it’s connected." else if (apps == null) "Loading" else "Apps you install show up here.", Modifier.padding(20.dp), palette.quietInk)
    LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 20.dp, top = 12.dp, end = 20.dp, bottom = bottom + 16.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        items(apps, key = { it.id }) { app ->
            val opacity by animateFloatAsState(if (app.id in model.removing) 0.4f else 1f, Motion.swap(), label = "removing")
            Column(Modifier.animateItem().graphicsLayer { alpha = opacity }) {
                TileArt(app.info?.art, app.name, Modifier.fillMaxWidth().aspectRatio(16f / 9).pressable("Open on TV", scale = 0.97f, enabled = app.id !in model.removing) { model.open(app.id) }.semantics { contentDescription = app.name }
                    .shadow(3.dp, RoundedCornerShape(12.dp)).clip(RoundedCornerShape(12.dp)))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Label(app.name, Modifier.weight(1f).clearAndSetSemantics {}, size = 13.sp, weight = FontWeight.Medium, lines = 1)
                    IconButton(R.drawable.ic_close, "Remove ${app.name}", size = 14.dp, color = palette.quietInk) { toRemove = app }
                }
            }
        }
    }
    toRemove?.let { app ->
        Question("Remove ${app.name}?", "This deletes the app and its data from your TV.", { toRemove = null }) {
            Pill("Cancel") { toRemove = null }
            Pill("Remove", Weight.Danger) { toRemove = null; model.remove(app) }
        }
    }
}

@Composable
private fun SetupPanel(model: Model, padding: PaddingValues) {
    var isAndroid by remember(model.selectedId) { mutableStateOf(if (model.kind == TvPlace.Kind.Unknown) model.isLikelyAndroid else model.kind == TvPlace.Kind.Android) }
    val steps = if (isAndroid) listOf("Open *Settings, System, About*", "Press *Android TV OS build* 7 times", "Go back to *Developer options*", "Turn on *USB debugging*")
    else listOf("Open *Settings, My Fire TV, About*", "Press *your TV’s name* 7 times", "Go back to *Developer options*", "Turn on *ADB debugging*")
    Column(Modifier.verticalScroll(rememberScrollState()).padding(padding).padding(top = 6.dp), Arrangement.spacedBy(16.dp)) {
        steps.forEachIndexed { index, step ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(28.dp).background(palette.fill, CircleShape), Alignment.Center) { Label("${index + 1}", size = 13.sp, weight = FontWeight.SemiBold) }
                androidx.compose.foundation.text.BasicText(emphasized(step), Modifier.padding(start = 14.dp), TextStyle(palette.ink, 16.sp, lineHeight = 1.35.em))
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (model.guide != null) Pill("Find my TV", Weight.Main, onClick = model::finishGuide)
            else Pill("Not working?") { model.showHelp(true) }
            if (model.kind == TvPlace.Kind.Unknown) Pill(if (isAndroid) "Have a Fire TV?" else "Not a Fire TV?") { isAndroid = !isAndroid }
        }
    }
}

private fun emphasized(text: String): AnnotatedString = buildAnnotatedString {
    text.split('*').forEachIndexed { index, part -> if (index % 2 == 1) withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(part) } else append(part) }
}
