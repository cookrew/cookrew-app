package dev.mygo

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.json.JSONObject

// The phone's own ear on Android (native/speech). start opens the system's recognizer in the
// app (SpeechRecognizer, partial words as they come) or, where no recognizer service is set,
// the system's own speech screen (RecognizerIntent); stop ends the hearing. Every hearing ends
// with one "final" (its words, maybe none) or one "error", sent as the plugin's "heard" event.
class SpeechPlugin : MyGoPlugin {
    private val main = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var gen = 0
    private var lastHeard = ""
    private var ready = false
    private var stopping = false
    private var asking = false
    private var done = true

    override fun call(method: String, args: JSONObject, reply: PluginReply) {
        when (method) {
            // Some recognizer always answers: the service in the app, or the system's speech screen.
            "available" -> reply.success(JSONObject().put("available", true))
            "start" -> PluginHost.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO)) { granted ->
                if (!granted) {
                    reply.failure(PluginFailure("Denied", "the app may not use the microphone"))
                    return@requestPermissions
                }
                release()
                gen += 1
                lastHeard = ""
                ready = false
                stopping = false
                done = false
                if (inlineAvailable()) listen(gen) else askSystem(gen)
                reply.success(null)
            }
            "stop" -> {
                stopping = true
                val r = recognizer
                if (r != null) {
                    r.stopListening()
                    // The service answers with its results; one that does not, still ends.
                    val g = gen
                    main.postDelayed({ if (g == gen) end(g, lastHeard) }, 3000)
                } else if (!asking) {
                    end(gen, lastHeard)
                }
                reply.success(null)
            }
            else -> reply.failure(PluginFailure("NoMethod", method))
        }
    }

    // Android 12 and later binds the recognizer in the system, so the app need not see its
    // package: isRecognitionAvailable answers false without a manifest <queries>, yet the
    // service the phone has set works.
    private fun inlineAvailable(): Boolean {
        val ctx = PluginHost.context
        if (SpeechRecognizer.isRecognitionAvailable(ctx)) return true
        if (Build.VERSION.SDK_INT >= 31) {
            return !Settings.Secure.getString(ctx.contentResolver, "voice_recognition_service").isNullOrEmpty()
        }
        return false
    }

    private fun intent(partial: Boolean) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, partial)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, PluginHost.context.packageName)
        // Dictation pauses to think: a short silence does not end it.
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L)
        putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L)
    }

    private fun best(b: Bundle?): String =
        b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()

    private fun listen(g: Int) {
        val r = try {
            SpeechRecognizer.createSpeechRecognizer(PluginHost.context)
        } catch (e: Exception) {
            askSystem(g)
            return
        }
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) { if (g == gen) ready = true }
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                val t = best(partial)
                if (g != gen || done || t.isEmpty()) return
                lastHeard = t
                send(JSONObject().put("kind", "partial").put("text", t))
            }
            override fun onResults(results: Bundle?) {
                end(g, best(results).ifEmpty { lastHeard })
            }
            override fun onError(error: Int) {
                if (g != gen || done) return
                when {
                    stopping || error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> end(g, lastHeard)
                    // No service could be reached: the system's speech screen instead.
                    error == SpeechRecognizer.ERROR_CLIENT && !ready && lastHeard.isEmpty() -> {
                        release()
                        askSystem(g)
                    }
                    else -> fail(g, why(error))
                }
            }
        })
        r.startListening(intent(true))
    }

    private fun askSystem(g: Int) {
        asking = true
        try {
            PluginHost.startForResult(intent(false)) { code, data ->
                asking = false
                val t = if (code == Activity.RESULT_OK) {
                    data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim().orEmpty()
                } else ""
                end(g, t)
            }
        } catch (e: ActivityNotFoundException) {
            asking = false
            fail(g, "this phone has no speech recognizer")
        }
    }

    private fun why(error: Int): String = when (error) {
        SpeechRecognizer.ERROR_AUDIO -> "the microphone could not be read"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "the app may not use the microphone"
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "the recognizer could not reach its network"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "the recognizer is busy"
        SpeechRecognizer.ERROR_SERVER, SpeechRecognizer.ERROR_SERVER_DISCONNECTED -> "the recognizer stopped"
        else -> "the recognizer failed ($error)"
    }

    private fun send(ev: JSONObject) = PluginHost.emit("speech", "heard", ev)

    private fun end(g: Int, text: String) {
        if (g != gen || done) return
        done = true
        release()
        send(JSONObject().put("kind", "final").put("text", text))
    }

    private fun fail(g: Int, message: String) {
        if (g != gen || done) return
        done = true
        release()
        send(JSONObject().put("kind", "error").put("message", message))
    }

    private fun release() {
        recognizer?.destroy()
        recognizer = null
    }
}
