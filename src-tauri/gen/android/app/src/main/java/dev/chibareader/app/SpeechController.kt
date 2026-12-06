package dev.chibareader.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.core.content.ContextCompat
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class SpeechController private constructor(context: Context) {
    data class VoiceInfo(
        val id: String,
        val name: String,
        val lang: String,
        val quality: Int,
        val default: Boolean,
    )

    data class QueueState(
        val queueId: Long,
        val index: Int,
        val paused: Boolean,
        val active: Boolean,
    )

    companion object {
        private const val INIT_TIMEOUT_SECONDS = 10L
        private const val MAX_LOOKAHEAD = 2

        @Volatile
        private var instance: SpeechController? = null

        fun get(context: Context): SpeechController {
            return instance ?: synchronized(this) {
                instance ?: SpeechController(context.applicationContext).also { instance = it }
            }
        }
    }

    private val appContext: Context = context.applicationContext
    private val audioManager = appContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val lock = Any()
    private val initLock = Any()

    private var tts: TextToSpeech? = null
    private var ttsInitialized = false

    private var queueId: Long = 0L
    private var speakEpoch: Long = 0L
    private var queueItems: List<String> = emptyList()
    private var currentIndex: Int = -1
    private var nextEnqueueIndex: Int = 0
    private var inFlightCount: Int = 0
    private var paused: Boolean = false
    private var queueLang: String? = null
    private var queueVoiceId: String? = null
    private var queueRate: Float = 1.0f
    private var displayRate: Double = 1.0
    private var resumeOnFocusGain: Boolean = false

    private var audioFocusRequest: AudioFocusRequest? = null
    private var hasAudioFocus: Boolean = false
    private var noisyReceiverRegistered: Boolean = false

    private val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                synchronized(lock) { resumeOnFocusGain = false }
                pause()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                val shouldResumeLater = synchronized(lock) {
                    val activePlaying = queueItems.isNotEmpty() && !paused
                    if (activePlaying) {
                        resumeOnFocusGain = true
                    }
                    activePlaying
                }
                if (shouldResumeLater) {
                    pause()
                }
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                val shouldResume = synchronized(lock) {
                    val r = resumeOnFocusGain && queueItems.isNotEmpty() && paused
                    resumeOnFocusGain = false
                    r
                }
                if (shouldResume) {
                    resume()
                }
            }
        }
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                val hasQueue = synchronized(lock) { queueItems.isNotEmpty() }
                if (hasQueue) {
                    synchronized(lock) { resumeOnFocusGain = false }
                    pause()
                } else {
                    ChibaAndroidPlugin.emitTtsRemote("pause")
                }
            }
        }
    }

    private fun ensureTts(): TextToSpeech? {
        synchronized(initLock) {
            val existing = tts
            if (existing != null && ttsInitialized) {
                return existing
            }
            existing?.let {
                try {
                    it.shutdown()
                } catch (_: Exception) {
                }
            }
            tts = null
            ttsInitialized = false

            val latch = CountDownLatch(1)
            var initStatus = TextToSpeech.ERROR
            var created: TextToSpeech? = null

            val createTask = Runnable {
                try {
                    created = TextToSpeech(appContext) { status ->
                        initStatus = status
                        latch.countDown()
                    }
                } catch (_: Throwable) {
                    initStatus = TextToSpeech.ERROR
                    latch.countDown()
                }
            }

            if (Looper.myLooper() == Looper.getMainLooper()) {
                createTask.run()
            } else {
                mainHandler.post(createTask)
            }

            val completed = try {
                latch.await(INIT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
            } catch (_: InterruptedException) {
                false
            }

            val instanceCreated = created
            if (!completed || initStatus != TextToSpeech.SUCCESS || instanceCreated == null) {
                try {
                    instanceCreated?.shutdown()
                } catch (_: Exception) {
                }
                return null
            }

            instanceCreated.setAudioAttributes(audioAttributes)
            instanceCreated.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {
                    handleUtteranceStart(utteranceId)
                }

                override fun onDone(utteranceId: String?) {
                    handleUtteranceFinished(utteranceId)
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    handleUtteranceFinished(utteranceId)
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    handleUtteranceFinished(utteranceId)
                }

                override fun onStop(utteranceId: String?, interrupted: Boolean) {
                    handleUtteranceStopped(utteranceId)
                }
            })

            tts = instanceCreated
            ttsInitialized = true
            return instanceCreated
        }
    }

    fun voices(): List<VoiceInfo> {
        val engine = ensureTts() ?: return emptyList()
        val rawVoices = try {
            engine.voices?.toList().orEmpty()
        } catch (_: Exception) {
            emptyList()
        }
        val defaultVoiceName = try {
            engine.defaultVoice?.name
        } catch (_: Exception) {
            null
        }
        val defaultLocale = Locale.getDefault()

        return rawVoices.mapNotNull { v ->
            val voiceName = v.name?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val locale = v.locale ?: return@mapNotNull null
            val langTag = locale.toLanguageTag().ifBlank { return@mapNotNull null }
            val quality = if (v.isNetworkConnectionRequired) {
                0
            } else {
                when {
                    v.quality >= Voice.QUALITY_HIGH -> 2
                    v.quality >= Voice.QUALITY_NORMAL -> 1
                    else -> 0
                }
            }
            val isDefault = if (defaultVoiceName != null) {
                voiceName == defaultVoiceName
            } else {
                locale.language == defaultLocale.language && locale.country == defaultLocale.country
            }
            VoiceInfo(
                id = voiceName,
                name = formatVoiceName(v, locale, defaultLocale),
                lang = langTag,
                quality = quality,
                default = isDefault,
            )
        }.sortedWith(
            compareByDescending<VoiceInfo> { it.quality }
                .thenByDescending { it.default }
                .thenBy { it.name },
        )
    }

    fun speakQueue(
        queueId: Long,
        items: List<String>,
        lang: String?,
        voiceId: String?,
        rate: Double?,
    ): Boolean {
        val replacedQueueId: Long
        synchronized(lock) {
            replacedQueueId = if (this.queueId != 0L && this.queueItems.isNotEmpty()) this.queueId else 0L
            clearQueueStateLocked()
        }
        if (replacedQueueId != 0L) {
            ChibaAndroidPlugin.emitTtsQueueDone(replacedQueueId)
        }

        val cleanItems = items.filter { it.isNotBlank() }
        if (cleanItems.isEmpty()) {
            ChibaAndroidPlugin.emitTtsQueueDone(queueId)
            return false
        }

        val engine = ensureTts()
        if (engine == null) {
            ChibaAndroidPlugin.emitTtsQueueDone(queueId)
            return false
        }

        requestAudioFocusAndNoisy()

        val progressToEmit: Triple<Long, Int, Boolean>
        val effectiveRate: Double
        synchronized(lock) {
            this.queueId = queueId
            this.queueItems = cleanItems
            this.queueLang = lang?.takeIf { it.isNotBlank() }
            this.queueVoiceId = voiceId?.takeIf { it.isNotBlank() }
            val r = (rate ?: 1.0).coerceIn(0.5, 2.5)
            this.displayRate = r
            this.queueRate = r.toFloat()
            this.resumeOnFocusGain = false
            effectiveRate = r
            startFromIndexLocked(engine, 0)
            progressToEmit = Triple(this.queueId, this.currentIndex, this.paused)
        }

        ReadAloudService.updatePlaybackIfRunning(playing = true, rate = effectiveRate)
        ChibaAndroidPlugin.emitTtsProgress(progressToEmit.first, progressToEmit.second, progressToEmit.third)
        return true
    }

    fun pause() {
        val engine = synchronized(initLock) { tts }
        val progressToEmit: Triple<Long, Int, Boolean>?
        val rateToUpdate: Double
        synchronized(lock) {
            if (queueItems.isEmpty() || paused) return
            paused = true
            speakEpoch += 1
            inFlightCount = 0
            rateToUpdate = displayRate
            progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, true) else null
        }
        try {
            engine?.stop()
        } catch (_: Exception) {
        }
        ReadAloudService.updatePlaybackIfRunning(playing = false, rate = rateToUpdate)
        if (progressToEmit != null) {
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit.first, progressToEmit.second, progressToEmit.third)
        }
    }

    fun resume() {
        val engine = ensureTts() ?: return
        val canResume = synchronized(lock) { queueItems.isNotEmpty() && paused }
        if (!canResume) return

        requestAudioFocusAndNoisy()

        val progressToEmit: Triple<Long, Int, Boolean>?
        val rateToUpdate: Double
        synchronized(lock) {
            if (queueItems.isEmpty() || !paused) return
            resumeOnFocusGain = false
            startFromIndexLocked(engine, currentIndex.coerceAtLeast(0))
            rateToUpdate = displayRate
            progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, paused) else null
        }
        ReadAloudService.updatePlaybackIfRunning(playing = true, rate = rateToUpdate)
        if (progressToEmit != null) {
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit.first, progressToEmit.second, progressToEmit.third)
        }
    }

    fun seek(delta: Int) {
        val engine = ensureTts()
        var doneQueueId = 0L
        var progressToEmit: Triple<Long, Int, Boolean>? = null
        var shouldAbandonAudio = false

        synchronized(lock) {
            if (queueItems.isEmpty()) return
            val base = if (currentIndex >= 0) currentIndex else 0
            val target = base + delta
            if (target >= queueItems.size) {
                doneQueueId = queueId
                clearQueueStateLocked()
                shouldAbandonAudio = true
            } else if (engine != null) {
                val clamped = target.coerceAtLeast(0)
                if (paused) {
                    currentIndex = clamped
                    nextEnqueueIndex = clamped
                    speakEpoch += 1
                    inFlightCount = 0
                    progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, true) else null
                } else {
                    startFromIndexLocked(engine, clamped)
                    progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, false) else null
                }
            }
        }

        if (shouldAbandonAudio) {
            try {
                engine?.stop()
            } catch (_: Exception) {
            }
            abandonAudioFocusAndNoisy()
            if (doneQueueId != 0L) {
                ChibaAndroidPlugin.emitTtsQueueDone(doneQueueId)
            }
            return
        }

        if (progressToEmit != null) {
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit!!.first, progressToEmit!!.second, progressToEmit!!.third)
        }
    }

    fun setPrefs(lang: String?, voiceId: String?, rate: Double?) {
        val engine = ensureTts()
        var progressToEmit: Triple<Long, Int, Boolean>? = null
        val rateToUpdate: Double
        val isPlaying: Boolean

        synchronized(lock) {
            if (lang != null) {
                queueLang = lang.takeIf { it.isNotBlank() }
            }
            if (voiceId != null) {
                queueVoiceId = voiceId.takeIf { it.isNotBlank() }
            }
            if (rate != null) {
                val r = rate.coerceIn(0.5, 2.5)
                displayRate = r
                queueRate = r.toFloat()
            }
            rateToUpdate = displayRate
            isPlaying = queueItems.isNotEmpty() && !paused
            if (isPlaying && engine != null) {
                startFromIndexLocked(engine, currentIndex.coerceAtLeast(0))
                if (queueId != 0L) {
                    progressToEmit = Triple(queueId, currentIndex, false)
                }
            }
        }

        ReadAloudService.updatePlaybackIfRunning(playing = isPlaying, rate = rateToUpdate)
        if (progressToEmit != null) {
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit!!.first, progressToEmit!!.second, progressToEmit!!.third)
        }
    }

    fun state(): QueueState {
        return synchronized(lock) {
            QueueState(
                queueId = queueId,
                index = currentIndex,
                paused = paused,
                active = queueItems.isNotEmpty(),
            )
        }
    }

    fun hasActiveQueue(): Boolean = synchronized(lock) { queueItems.isNotEmpty() }

    fun isPaused(): Boolean = synchronized(lock) { paused }

    fun stop() {
        val engine = synchronized(initLock) { tts }
        val doneQueueId: Long
        synchronized(lock) {
            doneQueueId = queueId
            clearQueueStateLocked()
        }
        try {
            engine?.stop()
        } catch (_: Exception) {
        }
        abandonAudioFocusAndNoisy()
        if (doneQueueId != 0L) {
            ChibaAndroidPlugin.emitTtsQueueDone(doneQueueId)
        }
    }

    private fun startFromIndexLocked(engine: TextToSpeech, idx: Int) {
        if (queueItems.isEmpty()) return
        val clamped = idx.coerceIn(0, queueItems.lastIndex)
        currentIndex = clamped
        nextEnqueueIndex = clamped
        paused = false
        speakEpoch += 1
        inFlightCount = 0

        applyEnginePrefs(engine)
        try {
            engine.stop()
        } catch (_: Exception) {
        }
        fillLookaheadLocked(engine, flushFirst = true)
    }

    private fun fillLookaheadLocked(engine: TextToSpeech, flushFirst: Boolean = false) {
        var first = flushFirst
        val maxLen = TextToSpeech.getMaxSpeechInputLength().coerceAtLeast(1000)
        while (!paused && inFlightCount < MAX_LOOKAHEAD && nextEnqueueIndex < queueItems.size) {
            val idx = nextEnqueueIndex++
            val rawText = queueItems[idx]
            val text = if (rawText.length > maxLen) rawText.take(maxLen) else rawText
            val utteranceId = "$speakEpoch:$idx"
            val queueMode = if (first) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            first = false

            val params = Bundle().apply {
                putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, utteranceId)
            }
            val res = try {
                engine.speak(text, queueMode, params, utteranceId)
            } catch (_: Exception) {
                TextToSpeech.ERROR
            }
            if (res == TextToSpeech.SUCCESS) {
                inFlightCount += 1
            }
        }
    }

    private fun applyEnginePrefs(engine: TextToSpeech) {
        try {
            engine.setSpeechRate(queueRate)
        } catch (_: Exception) {
        }
        val voiceId = queueVoiceId
        if (!voiceId.isNullOrBlank()) {
            val match = try {
                engine.voices?.firstOrNull { it.name == voiceId }
            } catch (_: Exception) {
                null
            }
            if (match != null) {
                try {
                    engine.voice = match
                    return
                } catch (_: Exception) {
                }
            }
        }
        val lang = queueLang
        if (!lang.isNullOrBlank()) {
            val locale = Locale.forLanguageTag(lang.replace('_', '-'))
            try {
                val res = engine.setLanguage(locale)
                if ((res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) &&
                    locale.language.isNotBlank()
                ) {
                    engine.setLanguage(Locale.forLanguageTag(locale.language))
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun handleUtteranceStart(utteranceId: String?) {
        val parsed = parseUtteranceId(utteranceId) ?: return
        val progressToEmit: Triple<Long, Int, Boolean>?
        synchronized(lock) {
            if (parsed.first != speakEpoch || paused) return
            currentIndex = parsed.second
            progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, false) else null
        }
        if (progressToEmit != null) {
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit.first, progressToEmit.second, progressToEmit.third)
        }
    }

    private fun handleUtteranceFinished(utteranceId: String?) {
        val parsed = parseUtteranceId(utteranceId) ?: return
        val engine = synchronized(initLock) { tts }
        var doneQueueId = 0L
        var shouldAbandon = false

        synchronized(lock) {
            if (parsed.first != speakEpoch) return
            inFlightCount = (inFlightCount - 1).coerceAtLeast(0)
            if (!paused) {
                if (nextEnqueueIndex < queueItems.size && engine != null) {
                    fillLookaheadLocked(engine, flushFirst = false)
                } else if (inFlightCount == 0) {
                    doneQueueId = queueId
                    clearQueueStateLocked()
                    shouldAbandon = true
                }
            }
        }

        if (shouldAbandon) {
            abandonAudioFocusAndNoisy()
            if (doneQueueId != 0L) {
                ChibaAndroidPlugin.emitTtsQueueDone(doneQueueId)
            }
        }
    }

    private fun handleUtteranceStopped(utteranceId: String?) {
        val parsed = parseUtteranceId(utteranceId) ?: return
        val progressToEmit: Triple<Long, Int, Boolean>?
        synchronized(lock) {
            if (parsed.first != speakEpoch) return
            inFlightCount = (inFlightCount - 1).coerceAtLeast(0)
            if (inFlightCount == 0 && !paused && queueItems.isNotEmpty()) {
                paused = true
                progressToEmit = if (queueId != 0L) Triple(queueId, currentIndex, true) else null
            } else {
                progressToEmit = null
            }
        }
        if (progressToEmit != null) {
            ReadAloudService.updatePlaybackIfRunning(playing = false, rate = displayRate)
            ChibaAndroidPlugin.emitTtsProgress(progressToEmit.first, progressToEmit.second, progressToEmit.third)
        }
    }

    private fun clearQueueStateLocked() {
        speakEpoch += 1
        inFlightCount = 0
        queueItems = emptyList()
        currentIndex = -1
        nextEnqueueIndex = 0
        paused = false
        resumeOnFocusGain = false
        queueId = 0L
    }

    private fun parseUtteranceId(utteranceId: String?): Pair<Long, Int>? {
        if (utteranceId.isNullOrBlank()) return null
        val sep = utteranceId.indexOf(':')
        if (sep <= 0) return null
        val epoch = utteranceId.substring(0, sep).toLongOrNull() ?: return null
        val index = utteranceId.substring(sep + 1).toIntOrNull() ?: return null
        return epoch to index
    }

    private fun requestAudioFocusAndNoisy() {
        synchronized(this) {
            if (!hasAudioFocus) {
                val req = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(audioAttributes)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusListener, mainHandler)
                    .build()
                    .also { audioFocusRequest = it }
                val res = audioManager.requestAudioFocus(req)
                hasAudioFocus = res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED ||
                    res == AudioManager.AUDIOFOCUS_REQUEST_DELAYED
            }
            if (!noisyReceiverRegistered) {
                try {
                    ContextCompat.registerReceiver(
                        appContext,
                        noisyReceiver,
                        IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                        ContextCompat.RECEIVER_NOT_EXPORTED,
                    )
                    noisyReceiverRegistered = true
                } catch (_: Exception) {
                }
            }
        }
    }

    private fun abandonAudioFocusAndNoisy() {
        synchronized(this) {
            if (hasAudioFocus) {
                audioFocusRequest?.let { req ->
                    try {
                        audioManager.abandonAudioFocusRequest(req)
                    } catch (_: Exception) {
                    }
                }
                hasAudioFocus = false
            }
            if (noisyReceiverRegistered) {
                try {
                    appContext.unregisterReceiver(noisyReceiver)
                } catch (_: Exception) {
                }
                noisyReceiverRegistered = false
            }
        }
    }

    private fun formatVoiceName(voice: Voice, voiceLocale: Locale, uiLocale: Locale): String {
        val langLabel = voiceLocale.getDisplayName(uiLocale).ifBlank { voiceLocale.toLanguageTag() }
        val networkSuffix = if (voice.isNetworkConnectionRequired) ", network" else ""
        return "$langLabel · ${voice.name}$networkSuffix"
    }
}
