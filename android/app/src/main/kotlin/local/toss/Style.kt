package local.toss

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** The room is neutral. Color only ever comes from the app on screen. */
@Immutable
class Palette(val isDark: Boolean) {
    private fun pick(light: Long, dark: Long) = Color(if (isDark) dark else light)
    val wall = pick(0xFFDDE4E8, 0xFF1B2631)
    val shelf = pick(0xFFF1F4F5, 0xFF131B23)
    val shelfEdge = pick(0xFFFFFFFF, 0xFF2B3946)
    val ink = pick(0xFF17222C, 0xFFE8EEF2)
    val quietInk = pick(0xFF51606C, 0xFF9AABB8)
    val chip = pick(0x9EFFFFFF, 0x14FFFFFF)
    val panel = pick(0xFFFBFCFD, 0xFF212D38)
    val chosen = pick(0xFFFBFCFD, 0xFF43525F)
    val fill = pick(0x1417222C, 0x1AFFFFFF)
    val error = pick(0xFFB3261E, 0xFFFF9D94)
}

val LocalPalette = staticCompositionLocalOf { Palette(false) }
val LocalCalm = staticCompositionLocalOf { false }
val palette @Composable get() = LocalPalette.current

val IdleGlow = Color(0xFF86AFCB)
val Bezel = Color(0xFF07090C)
val ScreenColor = Color(0xFF0E151C)
val ScreenInk = Color(0xFFF3F7F9)
val ScreenQuiet = Color(0xFFA9B8C3)
val Connected = Color(0xFF35B36B)
fun Color.argb() = toArgb()

object Motion {
    fun <T> swap() = tween<T>(280)
    fun <T> glow() = tween<T>(700)
    fun <T> land() = spring<T>(dampingRatio = 0.78f, stiffness = 260f)
    fun <T> press() = spring<T>(dampingRatio = 0.9f, stiffness = 1400f)
}

val Mona = FontFamily(Font(R.font.mona_sans, FontWeight.SemiBold, variationSettings = FontVariation.Settings(FontVariation.weight(600), FontVariation.width(122f))))

@Composable
fun Label(
    text: String, modifier: Modifier = Modifier, color: Color = palette.ink, size: TextUnit = 15.sp, weight: FontWeight = FontWeight.Normal,
    lines: Int = Int.MAX_VALUE, align: TextAlign = TextAlign.Start,
) = BasicText(text, modifier, TextStyle(color, size, weight, lineHeight = 1.35.em, textAlign = align), overflow = TextOverflow.Ellipsis, maxLines = lines)

/** Headlines shrink before they wrap or get cut. */
@Composable
fun Headline(text: String, modifier: Modifier = Modifier, color: Color = palette.ink, size: Float = 23f) = BasicText(
    text, modifier.semantics { heading() }, TextStyle(color, size.sp, FontWeight.SemiBold, fontFamily = Mona, letterSpacing = (-0.014).em, lineHeight = 1.15.em),
    maxLines = 1, overflow = TextOverflow.Ellipsis, autoSize = TextAutoSize.StepBased(minFontSize = 15.sp, maxFontSize = size.sp, stepSize = 0.5.sp))

/** Shrinks a little under the finger, straight away. */
@Composable
fun Modifier.pressable(label: String? = null, role: Role = Role.Button, scale: Float = 0.96f, enabled: Boolean = true, onClick: () -> Unit): Modifier {
    val touches = remember { MutableInteractionSource() }
    val isPressed by touches.collectIsPressedAsState()
    val size by animateFloatAsState(if (isPressed) scale else 1f, Motion.press(), label = "press")
    return graphicsLayer { scaleX = size; scaleY = size }.clickable(touches, null, enabled, label, role, onClick)
}

enum class Weight { Main, Quiet, Danger }

@Composable
fun Pill(text: String, weight: Weight = Weight.Quiet, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val (back, front) = when (weight) {
        Weight.Main -> palette.ink to palette.shelf
        Weight.Quiet -> palette.fill to palette.ink
        Weight.Danger -> Color(0xFFC62F26) to Color.White
    }
    // Drawn 40 high, but 48 to the finger.
    Box(modifier.height(48.dp).pressable(onClick = onClick), Alignment.Center) {
        Box(Modifier.height(40.dp).clip(CircleShape).background(back).padding(horizontal = 18.dp), Alignment.Center) {
            Label(text, color = front, size = 14.sp, weight = FontWeight.SemiBold, lines = 1)
        }
    }
}

@Composable
fun IconButton(icon: Int, label: String, modifier: Modifier = Modifier, size: Dp = 20.dp, color: Color = palette.ink, background: Color = Color.Transparent, turn: Float = 0f, onClick: () -> Unit) {
    Box(modifier.size(48.dp).pressable(onClick = onClick).semantics { contentDescription = label }, Alignment.Center) {
        Box(Modifier.size(38.dp).clip(CircleShape).background(background), Alignment.Center) {
            Image(painterResource(icon), null, Modifier.size(size).graphicsLayer { rotationZ = turn }, colorFilter = ColorFilter.tint(color))
        }
    }
}

@Composable
fun Switch(isOn: Boolean) {
    val track by animateColorAsState(if (isOn) Connected else palette.ink.copy(alpha = 0.22f), Motion.swap(), label = "track")
    val place by animateDpAsState(if (isOn) 23.dp else 3.dp, spring(0.85f, Spring.StiffnessMediumLow), label = "thumb")
    Box(Modifier.size(50.dp, 30.dp).clip(CircleShape).background(track)) {
        Box(Modifier.offset { androidx.compose.ui.unit.IntOffset(place.roundToPx(), 3.dp.roundToPx()) }.size(24.dp).clip(CircleShape).background(Color.White))
    }
}

/**
 * An app as the TV's home screen shows it: its banner, or its icon on its own color.
 * At `grow` 0 it's the bare icon, as on the phone's home screen.
 */
@Composable
fun TileArt(art: Art?, name: String, modifier: Modifier = Modifier, grow: () -> Float = { 1f }) {
    BoxWithConstraints(modifier, Alignment.Center) {
        val height = maxHeight
        when {
            art == null -> Box(Modifier.fillMaxSize().background(Color(0xFF33424F)), Alignment.Center) {
                Headline(name.take(1).uppercase(), color = ScreenInk.copy(alpha = 0.75f), size = (height.value * 0.4f).coerceAtLeast(16f))
            }
            art.isBanner -> Image(art.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else -> {
                Box(Modifier.fillMaxSize().graphicsLayer { alpha = ((grow() - 0.2f) / 0.4f).coerceIn(0f, 1f) }.background(lerp(Color.Black, art.tint, 0.55f)))
                Image(art.image, null, Modifier.fillMaxHeight().graphicsLayer {
                    val size = 1f - 0.38f * grow().coerceIn(0f, 1f)
                    scaleX = size
                    scaleY = size
                }.wrapContentSize(), contentScale = ContentScale.Fit)
            }
        }
    }
}
