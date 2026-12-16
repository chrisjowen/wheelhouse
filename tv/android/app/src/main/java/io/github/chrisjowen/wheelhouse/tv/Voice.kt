package io.github.chrisjowen.wheelhouse.tv

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.json.JSONObject

/**
 * Talk to Firstmate through Android's SpeechRecognizer, which on Google TV hears the remote's mic.
 * The page asks with `{type: "listen"}`; what is heard goes back to /tv's `window.wheelhouseTv`:
 * `hearing(text)` as it comes, `transcript(text)` when done, `unheard()` when nothing was (no
 * recogniser, no mic permission, silence or an error), and the page then offers typing instead.
 */
class Voice(private val activity: Activity, private val run: (String) -> Unit) : RecognitionListener {
    private var recognizer: SpeechRecognizer? = null
    private var waiting: String? = null

    fun listen(lang: String) {
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) return page("unheard")
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            waiting = lang
            activity.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST)
            return
        }
        start(lang)
    }

    /** The answer to the mic permission [listen] asked for. */
    fun permitted(granted: Boolean) {
        val lang = waiting ?: return
        waiting = null
        if (granted) start(lang) else page("unheard")
    }

    /** The page closed Talk to Firstmate, or the app is closing. */
    fun stop() {
        waiting = null
        halt()
    }

    /** The app left the screen while listening (not the mic permission's own dialog, which [listen] waits through). */
    fun pause() {
        if (recognizer == null) return
        halt()
        page("unheard")
    }

    private fun halt() {
        recognizer?.destroy()
        recognizer = null
    }

    private fun start(lang: String) {
        halt()
        recognizer = SpeechRecognizer.createSpeechRecognizer(activity).also {
            it.setRecognitionListener(this)
            it.startListening(
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            )
        }
    }

    private fun best(results: Bundle?): String? =
        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()

    private fun page(fn: String, text: String? = null) {
        val arg = if (text == null) "" else JSONObject.quote(text)
        run("window.wheelhouseTv&&window.wheelhouseTv.$fn&&window.wheelhouseTv.$fn($arg)")
    }

    override fun onPartialResults(partial: Bundle?) {
        best(partial)?.takeIf { it.isNotEmpty() }?.let { page("hearing", it) }
    }

    override fun onResults(results: Bundle?) {
        val text = best(results)
        halt()
        if (text.isNullOrEmpty()) page("unheard") else page("transcript", text)
    }

    override fun onError(error: Int) {
        if (recognizer == null) return
        halt()
        page("unheard")
    }

    override fun onReadyForSpeech(params: Bundle?) = Unit
    override fun onBeginningOfSpeech() = Unit
    override fun onRmsChanged(rmsdB: Float) = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(eventType: Int, params: Bundle?) = Unit

    companion object {
        const val REQUEST = 1
    }
}
