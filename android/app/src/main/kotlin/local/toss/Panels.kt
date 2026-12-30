package local.toss

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.Image
import androidx.compose.animation.animateColorAsState
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.launch

@Composable
fun SettingsPanel(model: Model, close: () -> Unit, padding: PaddingValues) {
    var isAskingKey by remember { mutableStateOf(false) }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(padding)) {
        Row(Modifier.fillMaxWidth().padding(bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Headline("Settings", Modifier.weight(1f))
            Pill("Help", modifier = Modifier.padding(end = 8.dp)) { close(); model.showHelp(true) }
            Pill("Done", Weight.Main, onClick = close)
        }
        val isScanning = model.scanKey != null
        Setting("Scan for malware", if (isScanning) "On. Looks apps up on VirusTotal before they install." else "Looks apps up on VirusTotal before they install. Needs a free key.", isScanning) { if (it) isAskingKey = true else model.stopScanning() }
        Setting("Open after installing", "Starts the app on your TV when it’s ready.", model.opensAfterInstall, model::openAfterInstall)
        Setting("Theme") { Tabs(Look.entries.map { it.label }, model.look.ordinal) { model.choose(Look.entries[it]) } }
        val updates = model.updates
        Setting("Update automatically", updateDetail(updates), updates.isAutomatic, updates::automatic)
        if (updates.ready != null) Pill("Update now", Weight.Main) { updates.install() }
        else if (!updates.isAutomatic || updates.state == Updates.State.Failed) Pill(if (updates.state == Updates.State.Failed) "Try again" else "Check for updates", onClick = updates::check)
        if (model.selectedId != null) Setting(model.tvName, "Forget it to choose another TV.") { Pill("Forget") { close(); model.forget() } }
    }
    if (isAskingKey) KeyDialog(model) { isAskingKey = false }
}

private fun updateDetail(updates: Updates) = "Version ${updates.version}. " + when (updates.state) {
    Updates.State.Idle -> ""
    Updates.State.Checking -> "Checking for a new one."
    Updates.State.Downloading -> "Getting the new one."
    Updates.State.Current -> "That’s the latest."
    Updates.State.Ready -> "${updates.ready} is ready."
    Updates.State.Failed -> "Couldn’t check for a new one."
}

@Composable
fun HelpPanel(model: Model, askAddress: () -> Unit, padding: PaddingValues) {
    val web = LocalUriHandler.current
    val checkup = model.checkup
    Column(Modifier.verticalScroll(rememberScrollState()).padding(padding).padding(top = 6.dp), Arrangement.spacedBy(16.dp)) {
        for (step in checkup.steps) Row(Modifier.clearAndSetSemantics { contentDescription = "${step.name}: ${step.state.label}" }, verticalAlignment = Alignment.CenterVertically) {
            val (icon, back) = when (step.state) {
                Checkup.State.Good -> R.drawable.ic_check to Color(0xFF4CC583)
                Checkup.State.Bad -> R.drawable.ic_alert to Color(0xFFF2B84B)
                Checkup.State.Unknown -> R.drawable.ic_dash to palette.fill
            }
            val shown by animateColorAsState(back, Motion.swap(), label = "step")
            Box(Modifier.size(28.dp).background(shown, CircleShape), Alignment.Center) {
                Image(painterResource(icon), null, Modifier.size(15.dp), colorFilter = ColorFilter.tint(if (step.state == Checkup.State.Unknown) palette.quietInk else ScreenColor))
            }
            Label(step.name, Modifier.padding(start = 14.dp), if (step.state == Checkup.State.Unknown) palette.quietInk else palette.ink, 16.sp, if (step.state == Checkup.State.Bad) FontWeight.SemiBold else FontWeight.Normal)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (checkup.needsAddress) Pill("Enter address", Weight.Main, onClick = askAddress)
            Pill("Done", if (checkup.needsAddress) Weight.Quiet else Weight.Main) { model.showHelp(false) }
        }
        // Fills in the versions, which everyone forgets. Nothing about the TV or the network.
        Pill("Report a problem") { web.openUri("$HOME/issues/new?template=bug.yml&version=${model.updates.version}&system=Android%20${android.os.Build.VERSION.RELEASE}") }
    }
}

@Composable
private fun Setting(title: String, detail: String, isOn: Boolean, onChange: (Boolean) -> Unit) =
    Setting(title, detail, Modifier.toggleable(isOn, remember { MutableInteractionSource() }, null, role = Role.Switch, onValueChange = onChange)) { Switch(isOn) }

@Composable
private fun Setting(title: String, detail: String? = null, modifier: Modifier = Modifier, control: @Composable () -> Unit) {
    Row(modifier.fillMaxWidth().heightIn(min = 70.dp).padding(vertical = 8.dp), Arrangement.spacedBy(16.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Label(title, size = 16.sp, weight = FontWeight.SemiBold, lines = 1)
            if (detail != null) Label(detail, Modifier.padding(top = 1.dp), palette.quietInk, 14.sp)
        }
        control()
    }
}

/** Grows from the chip it belongs to. */
@Composable
fun TvMenu(model: Model, askAddress: () -> Unit, close: () -> Unit) {
    var isShown by remember { mutableStateOf(false) }
    val shown by animateFloatAsState(if (isShown) 1f else 0f, Motion.press(), label = "menu")
    LaunchedEffect(Unit) { isShown = true }
    val drop = with(LocalDensity.current) { 50.dp.roundToPx() }
    Popup(Alignment.TopCenter, IntOffset(0, drop), close, PopupProperties(focusable = true)) {
        Column(Modifier.padding(12.dp).graphicsLayer { alpha = shown; scaleX = 0.94f + 0.06f * shown; scaleY = scaleX; transformOrigin = TransformOrigin(0.5f, 0f) }
            .shadow(12.dp, RoundedCornerShape(18.dp)).background(palette.panel).padding(7.dp).widthIn(min = 220.dp, max = 300.dp)) {
            for (tv in model.tvs) Choice(tv.name, tv.id == model.selectedId) { close(); model.select(tv) }
            if (model.tvs.isNotEmpty()) Box(Modifier.widthIn(max = 220.dp).fillMaxWidth().padding(horizontal = 10.dp, vertical = 5.dp).height(1.dp).background(palette.fill))
            Choice("Enter address", null) { close(); askAddress() }
        }
    }
}

/** Null when it's an action rather than one of several choices. */
@Composable
private fun Choice(label: String, isOn: Boolean?, onClick: () -> Unit) {
    Row(Modifier.height(48.dp).pressable(role = if (isOn == null) Role.Button else Role.RadioButton, scale = 0.98f, onClick = onClick).semantics { if (isOn != null) selected = isOn }.padding(horizontal = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).background(when (isOn) { true -> palette.ink; false -> palette.fill; null -> Color.Transparent }, CircleShape))
        Label(label, size = 15.sp, weight = if (isOn == true) FontWeight.SemiBold else FontWeight.Normal, lines = 1)
    }
}

@Composable
fun Question(title: String, detail: String, close: () -> Unit, extra: @Composable () -> Unit = {}, buttons: @Composable RowScope.() -> Unit) {
    Dialog(close) {
        Column(Modifier.widthIn(max = 360.dp).fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(palette.panel).padding(start = 24.dp, top = 24.dp, end = 16.dp, bottom = 14.dp)) {
            Headline(title, Modifier.padding(end = 8.dp), size = 20f)
            Label(detail, Modifier.padding(top = 6.dp, end = 8.dp), palette.quietInk, 15.sp)
            extra()
            Row(Modifier.fillMaxWidth().padding(top = 16.dp), Arrangement.spacedBy(8.dp, Alignment.End), content = buttons)
        }
    }
}

@Composable
private fun Field(value: String, hint: String, label: String, error: String?, type: KeyboardType, onChange: (String) -> Unit, onDone: () -> Unit) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Column(Modifier.padding(top = 18.dp, end = 8.dp)) {
        BasicTextField(value, onChange, Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = label }, textStyle = TextStyle(palette.ink, 16.sp), singleLine = true,
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = type, imeAction = ImeAction.Done), keyboardActions = KeyboardActions { onDone() }, cursorBrush = SolidColor(palette.ink)) { field ->
            Box(Modifier.height(50.dp).border(1.dp, palette.quietInk.copy(alpha = 0.7f), RoundedCornerShape(13.dp)).padding(horizontal = 14.dp), Alignment.CenterStart) {
                if (value.isEmpty()) Label(hint, color = palette.quietInk, size = 16.sp, lines = 1)
                field()
            }
        }
        if (error != null) Label(error, Modifier.padding(top = 6.dp), palette.error, 14.sp)
    }
}

@Composable
fun AddressDialog(model: Model, close: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val connect = { if (model.add(text)) close() else error = "Enter four numbers, like 192.168.1.20." }
    Question("TV’s IP address", "On your TV, look in Settings, Network.", close, {
        Field(text, "192.168.1.20", "TV’s IP address", error, KeyboardType.Uri, { text = it; error = null }, connect)
    }) {
        Pill("Cancel", onClick = close)
        Pill("Connect", Weight.Main, onClick = connect)
    }
}

@Composable
private fun KeyDialog(model: Model, close: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var isChecking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val web = LocalUriHandler.current
    val turnOn = {
        if (!isChecking) scope.launch {
            isChecking = true
            error = model.startScanning(text.trim())
            isChecking = false
            if (error == null) close()
        }
        Unit
    }
    Question("VirusTotal key", "It’s free with an account. Toss sends VirusTotal a fingerprint of each app, never the app itself.", close, {
        Field(text, "Paste your key", "VirusTotal key", error, KeyboardType.Password, { text = it; error = null }, turnOn)
    }) {
        Pill("Get a key") { web.openUri("https://www.virustotal.com/gui/my-apikey") }
        Spacer(Modifier.weight(1f))
        Pill(if (isChecking) "Checking" else "Turn on", Weight.Main, onClick = turnOn)
    }
}
