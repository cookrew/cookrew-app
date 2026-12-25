import Accelerate // not used here: linked for core/h264dec, whose own cgo flags an iOS build leaves behind
import AVFoundation
import Foundation
import Speech

// The phone's own ear on iOS (native/speech). start asks for speech recognition and the
// microphone (once), then feeds AVAudioEngine's input to SFSpeechRecognizer, sending partial
// words as they come; stop ends the audio and the recognizer's last words are the final ones.
// Every hearing ends with one "final" (its words, maybe none) or one "error", sent as the
// plugin's "heard" event.
final class SpeechPlugin: MyGoPlugin {
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var tapped = false
    private var gen = 0
    private var lastHeard = ""
    private var stopping = false
    private var done = true
    private var before: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?

    private static let fallback = Locale(identifier: "en-US")

    private func recognizer() -> SFSpeechRecognizer? {
        if let r = SFSpeechRecognizer(), r.isAvailable { return r }
        return SFSpeechRecognizer(locale: SpeechPlugin.fallback)
    }

    func call(_ method: String, _ args: [String: Any], _ reply: @escaping PluginReply) {
        switch method {
        case "available":
            reply(.success(["available": SFSpeechRecognizer() != nil || SFSpeechRecognizer(locale: SpeechPlugin.fallback) != nil]))
        case "start":
            askConsent { ok, why in
                guard ok else {
                    reply(.failure(PluginFailure("Denied", why)))
                    return
                }
                do {
                    try self.begin()
                    reply(.success(nil))
                } catch {
                    self.done = true
                    self.cleanup()
                    reply(.failure(PluginFailure("Failed", error.localizedDescription)))
                }
            }
        case "stop":
            stopping = true
            finishAudio()
            // The recognizer answers with its last words; one that does not, still ends.
            let g = gen
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                guard let self else { return }
                self.end(g, self.lastHeard)
            }
            reply(.success(nil))
        default:
            reply(.failure(PluginFailure("NoMethod", method)))
        }
    }

    // askConsent asks for speech recognition, then the microphone; done runs on the main thread.
    private func askConsent(_ done: @escaping (Bool, String) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else {
                    done(false, "the app may not use speech recognition")
                    return
                }
                AVAudioApplication.requestRecordPermission { granted in
                    DispatchQueue.main.async { done(granted, granted ? "" : "the app may not use the microphone") }
                }
            }
        }
    }

    private func failure(_ message: String) -> NSError {
        NSError(domain: "speech", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private func begin() throws {
        cleanup()
        gen += 1
        let g = gen
        lastHeard = ""
        stopping = false
        done = false
        guard let rec = recognizer() else { throw failure("this phone has no speech recognizer") }
        let session = AVAudioSession.sharedInstance()
        before = (session.category, session.mode, session.categoryOptions)
        try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw failure("this phone has no microphone") }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.addsPunctuation = true
        request = req
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in req.append(buffer) }
        tapped = true
        engine.prepare()
        try engine.start()
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async { self?.heard(g, result, error) }
        }
    }

    private func heard(_ g: Int, _ result: SFSpeechRecognitionResult?, _ error: Error?) {
        guard g == gen, !done else { return }
        if let r = result {
            let t = r.bestTranscription.formattedString
            if r.isFinal {
                end(g, t.isEmpty ? lastHeard : t)
                return
            }
            if !t.isEmpty {
                lastHeard = t
                PluginHost.emit("speech", "heard", ["kind": "partial", "text": t])
            }
        }
        guard let e = error else { return }
        // After stop, or once words were heard, the words so far are the hearing; so is no speech.
        let ns = e as NSError
        if stopping || !lastHeard.isEmpty || (ns.domain == "kAFAssistantErrorDomain" && ns.code == 1110) {
            end(g, lastHeard)
        } else {
            fail(g, e.localizedDescription)
        }
    }

    private func finishAudio() {
        if engine.isRunning { engine.stop() }
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        request?.endAudio()
    }

    private func cleanup() {
        finishAudio()
        task?.cancel()
        task = nil
        request = nil
        let session = AVAudioSession.sharedInstance()
        if let (category, mode, options) = before {
            try? session.setCategory(category, mode: mode, options: options)
            before = nil
        }
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func end(_ g: Int, _ text: String) {
        guard g == gen, !done else { return }
        done = true
        cleanup()
        PluginHost.emit("speech", "heard", ["kind": "final", "text": text])
    }

    private func fail(_ g: Int, _ message: String) {
        guard g == gen, !done else { return }
        done = true
        cleanup()
        PluginHost.emit("speech", "heard", ["kind": "error", "message": message])
    }
}
