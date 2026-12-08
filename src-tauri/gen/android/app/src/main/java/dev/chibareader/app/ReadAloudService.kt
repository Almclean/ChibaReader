package dev.chibareader.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import java.io.File
import java.util.concurrent.Executors

class ReadAloudService : Service() {
    companion object {
        const val CHANNEL_ID = "chiba_read_aloud"
        private const val NOTIFICATION_ID = 4201

        private const val ACTION_UPDATE = "dev.chibareader.app.READ_ALOUD_UPDATE"
        private const val ACTION_PLAY = "dev.chibareader.app.READ_ALOUD_PLAY"
        private const val ACTION_PAUSE = "dev.chibareader.app.READ_ALOUD_PAUSE"
        private const val ACTION_TOGGLE = "dev.chibareader.app.READ_ALOUD_TOGGLE"
        private const val ACTION_NEXT = "dev.chibareader.app.READ_ALOUD_NEXT"
        private const val ACTION_PREV = "dev.chibareader.app.READ_ALOUD_PREV"
        private const val ACTION_STOP = "dev.chibareader.app.READ_ALOUD_STOP"

        private const val EXTRA_TITLE = "title"
        private const val EXTRA_AUTHOR = "author"
        private const val EXTRA_COVER_PATH = "coverPath"
        private const val EXTRA_PLAYING = "playing"
        private const val EXTRA_RATE = "rate"

        private val mainHandler = Handler(Looper.getMainLooper())
        private val lock = Any()

        @Volatile
        private var instance: ReadAloudService? = null

        private var latestTitle: String? = null
        private var latestAuthor: String? = null
        private var latestCoverPath: String? = null
        private var latestPlaying: Boolean = false
        private var latestRate: Double = 1.0

        fun startOrUpdate(
            context: Context,
            title: String,
            author: String?,
            coverPath: String?,
            playing: Boolean,
            rate: Double,
        ) {
            synchronized(lock) {
                latestTitle = title
                latestAuthor = author
                latestCoverPath = coverPath
                latestPlaying = playing
                latestRate = rate
            }

            val running = instance
            if (running != null) {
                mainHandler.post {
                    instance?.applyState(title, author, coverPath, playing, rate)
                }
                return
            }

            val intent = Intent(context, ReadAloudService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_AUTHOR, author)
                putExtra(EXTRA_COVER_PATH, coverPath)
                putExtra(EXTRA_PLAYING, playing)
                putExtra(EXTRA_RATE, rate)
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                // Background foreground-service start restriction on API 31+; degrade safely.
            }
        }

        fun updatePlaybackIfRunning(playing: Boolean, rate: Double) {
            val titleSnapshot: String
            val authorSnapshot: String?
            val coverSnapshot: String?
            synchronized(lock) {
                latestPlaying = playing
                latestRate = rate
                titleSnapshot = latestTitle ?: return
                authorSnapshot = latestAuthor
                coverSnapshot = latestCoverPath
            }
            if (instance != null) {
                mainHandler.post {
                    instance?.applyState(titleSnapshot, authorSnapshot, coverSnapshot, playing, rate)
                }
            }
        }

        fun stop(context: Context) {
            synchronized(lock) {
                latestTitle = null
                latestAuthor = null
                latestCoverPath = null
                latestPlaying = false
            }
            val running = instance
            if (running != null) {
                mainHandler.post {
                    instance?.stopForegroundAndSelf()
                }
            } else {
                try {
                    context.stopService(Intent(context, ReadAloudService::class.java))
                } catch (_: Exception) {
                }
            }
        }
    }

    private lateinit var mediaSession: MediaSessionCompat
    private val remoteExecutor = Executors.newSingleThreadExecutor()
    private val coverExecutor = Executors.newSingleThreadExecutor()

    private var cachedCoverPath: String? = null
    private var cachedCoverBitmap: Bitmap? = null
    private var currentTitle: String = "ChibaReader"
    private var currentAuthor: String = ""
    private var currentPlaying: Boolean = false
    private var currentRate: Double = 1.0

    override fun onCreate() {
        super.onCreate()
        instance = this
        ensureNotificationChannel()

        mediaSession = MediaSessionCompat(this, "ChibaReadAloud").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    handleRemoteAction("play")
                }

                override fun onPause() {
                    handleRemoteAction("pause")
                }

                override fun onSkipToNext() {
                    handleRemoteAction("next")
                }

                override fun onSkipToPrevious() {
                    handleRemoteAction("prev")
                }

                override fun onStop() {
                    handleRemoteAction("stop")
                }
            })
            isActive = true
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> {
                ensureForegroundSeed()
                handleRemoteAction("play")
            }
            ACTION_PAUSE -> {
                ensureForegroundSeed()
                handleRemoteAction("pause")
            }
            ACTION_TOGGLE -> {
                ensureForegroundSeed()
                handleRemoteAction("toggle")
            }
            ACTION_NEXT -> {
                ensureForegroundSeed()
                handleRemoteAction("next")
            }
            ACTION_PREV -> {
                ensureForegroundSeed()
                handleRemoteAction("prev")
            }
            ACTION_STOP -> {
                handleRemoteAction("stop")
            }
            else -> {
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: synchronized(lock) { latestTitle }
                if (title.isNullOrBlank()) {
                    ensureForegroundSeed()
                    stopForegroundAndSelf()
                    return START_NOT_STICKY
                }
                val author = intent?.getStringExtra(EXTRA_AUTHOR) ?: synchronized(lock) { latestAuthor }
                val coverPath = intent?.getStringExtra(EXTRA_COVER_PATH) ?: synchronized(lock) { latestCoverPath }
                val playing = if (intent?.hasExtra(EXTRA_PLAYING) == true) {
                    intent.getBooleanExtra(EXTRA_PLAYING, false)
                } else {
                    synchronized(lock) { latestPlaying }
                }
                val rate = if (intent?.hasExtra(EXTRA_RATE) == true) {
                    intent.getDoubleExtra(EXTRA_RATE, 1.0)
                } else {
                    synchronized(lock) { latestRate }
                }
                applyState(title, author, coverPath, playing, rate)
            }
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        if (!currentPlaying) {
            stopForegroundAndSelf()
        }
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        mediaSession.isActive = false
        mediaSession.release()
        remoteExecutor.shutdownNow()
        coverExecutor.shutdownNow()
        cachedCoverBitmap?.recycle()
        cachedCoverBitmap = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun ensureForegroundSeed() {
        val t: String
        val a: String?
        val p: Boolean
        val r: Double
        synchronized(lock) {
            t = latestTitle ?: currentTitle
            a = latestAuthor ?: currentAuthor
            p = latestPlaying
            r = latestRate
        }
        currentTitle = t
        currentAuthor = a ?: ""
        currentPlaying = p
        currentRate = r
        updateMediaSession(cachedCoverBitmap)
        startForegroundCompat(buildNotification(cachedCoverBitmap))
    }

    private fun applyState(
        title: String,
        author: String?,
        coverPath: String?,
        playing: Boolean,
        rate: Double,
    ) {
        currentTitle = title
        currentAuthor = author ?: ""
        currentPlaying = playing
        currentRate = if (rate > 0.0) rate else 1.0

        val bitmapForImmediate = if (coverPath != null && coverPath == cachedCoverPath) {
            cachedCoverBitmap
        } else {
            if (coverPath == null) {
                cachedCoverPath = null
                cachedCoverBitmap?.recycle()
                cachedCoverBitmap = null
            }
            null
        }

        updateMediaSession(bitmapForImmediate)
        startForegroundCompat(buildNotification(bitmapForImmediate))

        if (!coverPath.isNullOrBlank() && coverPath != cachedCoverPath) {
            val targetPath = coverPath
            coverExecutor.execute {
                val decoded = try {
                    val f = File(targetPath)
                    if (f.isFile) BitmapFactory.decodeFile(f.absolutePath) else null
                } catch (_: Throwable) {
                    null
                }
                mainHandler.post {
                    if (instance !== this) {
                        decoded?.recycle()
                        return@post
                    }
                    val old = cachedCoverBitmap
                    cachedCoverPath = targetPath
                    cachedCoverBitmap = decoded
                    if (old != null && old !== decoded) {
                        old.recycle()
                    }
                    if (synchronized(lock) { latestTitle != null }) {
                        updateMediaSession(decoded)
                        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                        nm.notify(NOTIFICATION_ID, buildNotification(decoded))
                    }
                }
            }
        }
    }

    private fun updateMediaSession(coverBitmap: Bitmap?) {
        val metaBuilder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
        if (currentAuthor.isNotBlank()) {
            metaBuilder.putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentAuthor)
        }
        if (coverBitmap != null) {
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, coverBitmap)
            metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_DISPLAY_ICON, coverBitmap)
        }
        mediaSession.setMetadata(metaBuilder.build())

        val playbackState = PlaybackStateCompat.Builder()
            .setActions(
                PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PAUSE or
                    PlaybackStateCompat.ACTION_PLAY_PAUSE or
                    PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                    PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackStateCompat.ACTION_STOP,
            )
            .setState(
                if (currentPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED,
                PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN,
                if (currentPlaying) currentRate.toFloat() else 0f,
            )
            .build()
        mediaSession.setPlaybackState(playbackState)
    }

    private fun buildNotification(coverBitmap: Bitmap?): Notification {
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val prevPending = servicePendingIntent(1, ACTION_PREV)
        val toggleAction = if (currentPlaying) ACTION_PAUSE else ACTION_PLAY
        val toggleIcon = if (currentPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val toggleLabel = if (currentPlaying) "Pause" else "Play"
        val togglePending = servicePendingIntent(2, toggleAction)
        val nextPending = servicePendingIntent(3, ACTION_NEXT)
        val stopPending = servicePendingIntent(4, ACTION_STOP)

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(currentTitle)
            .setContentText(currentAuthor.ifBlank { "Reading aloud" })
            .setSmallIcon(R.drawable.ic_notification_book)
            .setContentIntent(contentIntent)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(currentPlaying)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setDeleteIntent(stopPending)
            .addAction(android.R.drawable.ic_media_previous, "Previous", prevPending)
            .addAction(toggleIcon, toggleLabel, togglePending)
            .addAction(android.R.drawable.ic_media_next, "Next", nextPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPending)
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2),
            )

        if (coverBitmap != null) {
            builder.setLargeIcon(coverBitmap)
        }
        return builder.build()
    }

    private fun servicePendingIntent(requestCode: Int, action: String): PendingIntent {
        val intent = Intent(this, ReadAloudService::class.java).setAction(action)
        return PendingIntent.getService(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun startForegroundCompat(notification: Notification) {
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
            )
        } catch (_: Exception) {
            // Gracefully degrade if foreground transition is restricted.
        }
    }

    private fun stopForegroundAndSelf() {
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        stopSelf()
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val existing = nm.getNotificationChannel(CHANNEL_ID)
        if (existing == null) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Read aloud",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Playback controls while reading books aloud"
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun handleRemoteAction(action: String) {
        remoteExecutor.execute {
            val speech = SpeechController.get(this)
            when (action) {
                "play" -> {
                    if (speech.hasActiveQueue()) {
                        speech.resume()
                    } else {
                        ChibaAndroidPlugin.emitTtsRemote("play")
                    }
                }
                "pause" -> {
                    if (speech.hasActiveQueue()) {
                        speech.pause()
                    } else {
                        ChibaAndroidPlugin.emitTtsRemote("pause")
                    }
                }
                "toggle" -> {
                    if (speech.hasActiveQueue()) {
                        if (speech.isPaused()) speech.resume() else speech.pause()
                    } else {
                        ChibaAndroidPlugin.emitTtsRemote("toggle")
                    }
                }
                "next" -> {
                    if (speech.hasActiveQueue()) {
                        speech.seek(1)
                    } else {
                        ChibaAndroidPlugin.emitTtsRemote("next")
                    }
                }
                "prev" -> {
                    if (speech.hasActiveQueue()) {
                        speech.seek(-1)
                    } else {
                        ChibaAndroidPlugin.emitTtsRemote("prev")
                    }
                }
                "stop" -> {
                    ChibaAndroidPlugin.emitTtsRemote("stop")
                    speech.stop()
                    stop(this)
                }
            }
        }
    }
}
