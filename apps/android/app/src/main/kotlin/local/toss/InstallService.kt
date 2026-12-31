package local.toss

import android.annotation.SuppressLint
import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import androidx.compose.runtime.snapshotFlow
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

class TossApp : Application() {
    val model by lazy { Model(this) }
}

/** Keeps an install going when you leave the app or the screen turns off. Newer versions of Android hide the progress unless notifications are allowed, which isn't worth asking for. */
@SuppressLint("NotificationPermission", "MissingPermission")
class InstallService : Service() {
    private val scope = MainScope()
    private val lock by lazy { getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toss:install") }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        val model = (application as TossApp).model
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL, "Installing", NotificationManager.IMPORTANCE_LOW))
        val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
        ServiceCompat.startForeground(this, 1, notification(model.install?.name, 0), type)
        lock.acquire(30 * 60_000L)
        scope.launch {
            snapshotFlow { model.install?.takeIf { it.isWorking }?.let { it.name to (it.progress * 20).toInt() * 5 } }.distinctUntilChanged().collectLatest { now ->
                if (now == null) {
                    // The next app in line may be about to start.
                    delay(1500)
                    stopSelf()
                } else getSystemService(NotificationManager::class.java).notify(1, notification(now.first, now.second))
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_NOT_STICKY

    override fun onDestroy() {
        scope.cancel()
        if (lock.isHeld) lock.release()
    }

    private fun notification(name: String?, percent: Int): Notification = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_tv)
        .setContentTitle("Installing ${name ?: "an app"}")
        .setProgress(100, percent, percent == 0)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE))
        .build()

    private companion object { const val CHANNEL = "install" }
}
