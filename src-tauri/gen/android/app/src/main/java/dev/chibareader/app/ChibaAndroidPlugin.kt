package dev.chibareader.app

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.webkit.WebViewCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

@InvokeArg
class RegisterEventChannelArgs {
    var channel: Channel? = null
}

@InvokeArg
class CopyContentUriArgs {
    var uri: String? = null
    var destDir: String? = null
}

@InvokeArg
class ExtractAssetArgs {
    var assetPath: String? = null
    var destPath: String? = null
}

@InvokeArg
class ShareFileArgs {
    var path: String? = null
    var mimeType: String? = null
    var title: String? = null
}

@InvokeArg
class PdfRenderCoverArgs {
    var pdfPath: String? = null
    var outJpgPath: String? = null
    var targetHeight: Int? = null
}

@InvokeArg
class DecodeImageToJpegArgs {
    var path: String? = null
    var outJpgPath: String? = null
}

@InvokeArg
class TtsSpeakQueueArgs {
    var queueId: Long? = null
    var items: List<String>? = null
    var lang: String? = null
    var voiceId: String? = null
    var rate: Double? = null
}

@InvokeArg
class TtsSeekArgs {
    var delta: Int? = null
}

@InvokeArg
class TtsSetPrefsArgs {
    var lang: String? = null
    var voiceId: String? = null
    var rate: Double? = null
}

@InvokeArg
class TtsNowPlayingArgs {
    var title: String? = null
    var author: String? = null
    var coverPath: String? = null
    var playing: Boolean? = null
    var rate: Double? = null
}

@InvokeArg
class SetSystemBarsArgs {
    var dark: Boolean? = null
    var reading: Boolean? = null
}

@TauriPlugin
class ChibaAndroidPlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        private const val PREFS_NAME = "chiba_android_prefs"
        private const val KEY_ASKED_NOTIFICATIONS = "asked_post_notifications"
        private const val REQ_POST_NOTIFICATIONS = 1001

        private val channelLock = Any()

        @Volatile
        private var eventChannel: Channel? = null
        private val pendingIncomingPaths = mutableListOf<String>()

        fun deliverIncomingPaths(paths: List<String>) {
            val clean = paths.filter { it.isNotBlank() }
            if (clean.isEmpty()) return
            val channel: Channel?
            synchronized(channelLock) {
                channel = eventChannel
                if (channel == null) {
                    pendingIncomingPaths.addAll(clean)
                    return
                }
            }
            sendOpenIntent(channel!!, clean)
        }

        fun emitTtsProgress(queueId: Long, index: Int, paused: Boolean) {
            val channel = synchronized(channelLock) { eventChannel } ?: return
            val payload = JSObject().apply {
                put("type", "ttsProgress")
                put("queueId", queueId)
                put("index", index)
                put("paused", paused)
            }
            safeChannelSend(channel, payload)
        }

        fun emitTtsQueueDone(queueId: Long) {
            val channel = synchronized(channelLock) { eventChannel } ?: return
            val payload = JSObject().apply {
                put("type", "ttsQueueDone")
                put("queueId", queueId)
            }
            safeChannelSend(channel, payload)
        }

        fun emitTtsRemote(action: String) {
            val channel = synchronized(channelLock) { eventChannel } ?: return
            val payload = JSObject().apply {
                put("type", "ttsRemote")
                put("action", action)
            }
            safeChannelSend(channel, payload)
        }

        private fun sendOpenIntent(channel: Channel, paths: List<String>) {
            val payload = JSObject().apply {
                put("type", "openIntent")
                put("paths", JSArray(paths))
            }
            safeChannelSend(channel, payload)
        }

        private fun safeChannelSend(channel: Channel, payload: JSObject) {
            try {
                channel.send(payload)
            } catch (_: Throwable) {
            }
        }
    }

    private val ioExecutor = Executors.newFixedThreadPool(4)
    private val ttsExecutor = Executors.newSingleThreadExecutor()

    @Command
    fun registerEventChannel(invoke: Invoke) {
        val args = invoke.parseArgs(RegisterEventChannelArgs::class.java)
        val channel = args.channel
        if (channel == null) {
            invoke.reject("channel is required")
            return
        }
        val flushedPaths: List<String>
        synchronized(channelLock) {
            eventChannel = channel
            flushedPaths = if (pendingIncomingPaths.isNotEmpty()) {
                pendingIncomingPaths.toList().also { pendingIncomingPaths.clear() }
            } else {
                emptyList()
            }
        }
        invoke.resolve(JSObject().put("ok", true))
        if (flushedPaths.isNotEmpty()) {
            sendOpenIntent(channel, flushedPaths)
        }
    }

    @Command
    fun copyContentUri(invoke: Invoke) {
        val args = invoke.parseArgs(CopyContentUriArgs::class.java)
        val uri = args.uri?.takeIf { it.isNotBlank() }
        val destDir = args.destDir?.takeIf { it.isNotBlank() }
        if (uri == null || destDir == null) {
            invoke.reject("uri and destDir are required")
            return
        }
        ioExecutor.execute {
            try {
                val res = FileHelper.copyContentUri(activity, uri, destDir)
                val out = JSObject().apply {
                    put("path", res.path)
                    put("displayName", res.displayName)
                    put("mimeType", res.mimeType ?: JSONObject.NULL)
                }
                invoke.resolve(out)
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to copy content URI")
            }
        }
    }

    @Command
    fun extractAsset(invoke: Invoke) {
        val args = invoke.parseArgs(ExtractAssetArgs::class.java)
        val assetPath = args.assetPath?.takeIf { it.isNotBlank() }
        val destPath = args.destPath?.takeIf { it.isNotBlank() }
        if (assetPath == null || destPath == null) {
            invoke.reject("assetPath and destPath are required")
            return
        }
        ioExecutor.execute {
            try {
                val ok = FileHelper.extractAsset(activity, assetPath, destPath)
                invoke.resolve(JSObject().put("ok", ok))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to extract asset")
            }
        }
    }

    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.parseArgs(ShareFileArgs::class.java)
        val path = args.path?.takeIf { it.isNotBlank() }
        val mimeType = args.mimeType?.takeIf { it.isNotBlank() }
        if (path == null || mimeType == null) {
            invoke.reject("path and mimeType are required")
            return
        }
        val file = File(path)
        if (!file.isFile) {
            invoke.reject("File not found: $path")
            return
        }
        activity.runOnUiThread {
            try {
                val authority = "${activity.packageName}.fileprovider"
                val uri = FileProvider.getUriForFile(activity, authority, file)
                val sendIntent = Intent(Intent.ACTION_SEND).apply {
                    type = mimeType
                    putExtra(Intent.EXTRA_STREAM, uri)
                    if (!args.title.isNullOrBlank()) {
                        putExtra(Intent.EXTRA_SUBJECT, args.title)
                        putExtra(Intent.EXTRA_TITLE, args.title)
                    }
                    clipData = ClipData.newUri(activity.contentResolver, args.title ?: file.name, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                val chooser = Intent.createChooser(sendIntent, args.title).apply {
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivity(chooser)
                invoke.resolve(JSObject().put("shared", true))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to share file")
            }
        }
    }

    @Command
    fun pdfRenderCover(invoke: Invoke) {
        val args = invoke.parseArgs(PdfRenderCoverArgs::class.java)
        val pdfPath = args.pdfPath?.takeIf { it.isNotBlank() }
        val outJpgPath = args.outJpgPath?.takeIf { it.isNotBlank() }
        val targetHeight = args.targetHeight ?: 420
        if (pdfPath == null || outJpgPath == null) {
            invoke.reject("pdfPath and outJpgPath are required")
            return
        }
        ioExecutor.execute {
            try {
                val ok = PdfHelper.renderCover(pdfPath, outJpgPath, targetHeight)
                invoke.resolve(JSObject().put("ok", ok))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to render PDF cover")
            }
        }
    }

    @Command
    fun decodeImageToJpeg(invoke: Invoke) {
        val args = invoke.parseArgs(DecodeImageToJpegArgs::class.java)
        val path = args.path?.takeIf { it.isNotBlank() }
        val outJpgPath = args.outJpgPath?.takeIf { it.isNotBlank() }
        if (path == null || outJpgPath == null) {
            invoke.reject("path and outJpgPath are required")
            return
        }
        ioExecutor.execute {
            try {
                val ok = FileHelper.decodeImageToJpeg(path, outJpgPath)
                invoke.resolve(JSObject().put("ok", ok))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to decode image")
            }
        }
    }

    @Command
    fun ttsVoices(invoke: Invoke) {
        ttsExecutor.execute {
            try {
                val voices = SpeechController.get(activity).voices()
                val arr = JSArray()
                for (v in voices) {
                    val obj = JSObject().apply {
                        put("id", v.id)
                        put("name", v.name)
                        put("lang", v.lang)
                        put("quality", v.quality)
                        put("default", v.default)
                    }
                    arr.put(obj)
                }
                invoke.resolve(JSObject().put("voices", arr))
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to list TTS voices")
            }
        }
    }

    @Command
    fun ttsSpeakQueue(invoke: Invoke) {
        val args = invoke.parseArgs(TtsSpeakQueueArgs::class.java)
        val queueId = args.queueId
        val items = args.items
        if (queueId == null || items == null) {
            invoke.reject("queueId and items are required")
            return
        }
        ttsExecutor.execute {
            try {
                val started = SpeechController.get(activity).speakQueue(
                    queueId = queueId,
                    items = items,
                    lang = args.lang,
                    voiceId = args.voiceId,
                    rate = args.rate,
                )
                invoke.resolve(JSObject().put("started", started))
            } catch (t: Throwable) {
                emitTtsQueueDone(queueId)
                invoke.reject(t.message ?: "Failed to start TTS queue")
            }
        }
    }

    @Command
    fun ttsPause(invoke: Invoke) {
        ttsExecutor.execute {
            try {
                SpeechController.get(activity).pause()
                invoke.resolve(JSObject())
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to pause TTS")
            }
        }
    }

    @Command
    fun ttsResume(invoke: Invoke) {
        ttsExecutor.execute {
            try {
                SpeechController.get(activity).resume()
                invoke.resolve(JSObject())
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to resume TTS")
            }
        }
    }

    @Command
    fun ttsSeek(invoke: Invoke) {
        val args = invoke.parseArgs(TtsSeekArgs::class.java)
        val delta = args.delta ?: 0
        ttsExecutor.execute {
            try {
                SpeechController.get(activity).seek(delta)
                invoke.resolve(JSObject())
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to seek TTS")
            }
        }
    }

    @Command
    fun ttsSetPrefs(invoke: Invoke) {
        val args = invoke.parseArgs(TtsSetPrefsArgs::class.java)
        ttsExecutor.execute {
            try {
                SpeechController.get(activity).setPrefs(args.lang, args.voiceId, args.rate)
                invoke.resolve(JSObject())
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to update TTS preferences")
            }
        }
    }

    @Command
    fun ttsState(invoke: Invoke) {
        ttsExecutor.execute {
            try {
                val st = SpeechController.get(activity).state()
                val res = JSObject().apply {
                    put("queueId", st.queueId)
                    put("index", st.index)
                    put("paused", st.paused)
                    put("active", st.active)
                }
                invoke.resolve(res)
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to get TTS state")
            }
        }
    }

    @Command
    fun ttsStop(invoke: Invoke) {
        ttsExecutor.execute {
            try {
                SpeechController.get(activity).stop()
                invoke.resolve(JSObject())
            } catch (t: Throwable) {
                invoke.reject(t.message ?: "Failed to stop TTS")
            }
        }
    }

    @Command
    fun ttsNowPlaying(invoke: Invoke) {
        val args = invoke.parseArgs(TtsNowPlayingArgs::class.java)
        val title = args.title?.takeIf { it.isNotBlank() }
        if (title == null) {
            ReadAloudService.stop(activity)
            invoke.resolve(JSObject())
            return
        }

        requestPostNotificationsOnceIfNeeded()
        ReadAloudService.startOrUpdate(
            context = activity,
            title = title,
            author = args.author,
            coverPath = args.coverPath,
            playing = args.playing ?: false,
            rate = args.rate ?: 1.0,
        )
        invoke.resolve(JSObject())
    }

    @Command
    fun setSystemBars(invoke: Invoke) {
        val args = invoke.parseArgs(SetSystemBarsArgs::class.java)
        (MainActivity.currentActivity() ?: activity as? MainActivity)?.setSystemBars(args.dark, args.reading ?: false)
        invoke.resolve(JSObject())
    }

    @Command
    fun getPlatformInfo(invoke: Invoke) {
        val pkg = WebViewCompat.getCurrentWebViewPackage(activity)
        val versionName = pkg?.versionName
        val chromiumMajor = versionName?.let {
            Regex("^(\\d+)").find(it)?.groupValues?.get(1)?.toIntOrNull()
        }
        val fontScale = activity.resources.configuration.fontScale.toDouble()
        val res = JSObject().apply {
            put("os", "android")
            put("webViewVersion", versionName ?: JSONObject.NULL)
            put("chromiumMajor", chromiumMajor ?: JSONObject.NULL)
            put("fontScale", fontScale)
        }
        invoke.resolve(res)
    }

    private fun requestPostNotificationsOnceIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) return

        val prefs = activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (prefs.getBoolean(KEY_ASKED_NOTIFICATIONS, false)) return
        prefs.edit().putBoolean(KEY_ASKED_NOTIFICATIONS, true).apply()

        activity.runOnUiThread {
            try {
                ActivityCompat.requestPermissions(
                    activity,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    REQ_POST_NOTIFICATIONS,
                )
            } catch (_: Throwable) {
            }
        }
    }
}
