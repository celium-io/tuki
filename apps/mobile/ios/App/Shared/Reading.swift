import AVFAudio
import Combine
import Foundation

// AVSpeechSynthesizer may report an old cancellation after a new reading starts.
final class Reading: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    private let voice = AVSpeechSynthesizer()
    private var utterance: AVSpeechUtterance?
    private var chunks = SpeechChunks("")
    private var completion: ((Bool) -> Void)?
    @Published private(set) var speaking = false

    override init() {
        super.init()
        voice.delegate = self
    }

    func read(_ text: String, completion: ((Bool) -> Void)? = nil) {
        stop()
        chunks = SpeechChunks(text)
        guard let first = chunks.next() else {
            completion?(false)
            return
        }
        self.completion = completion
        speaking = true
        speak(first)
    }

    private func speak(_ text: String) {
        let next = AVSpeechUtterance(string: text)
        utterance = next
        voice.speak(next)
    }

    func stop() {
        guard let utterance else { return }
        voice.stopSpeaking(at: .immediate)
        finish(utterance, success: false)
    }

    private func finish(_ current: AVSpeechUtterance, success: Bool) {
        guard current === utterance else { return }
        if success, let next = chunks.next() {
            speak(next)
            return
        }
        let done = completion
        chunks = SpeechChunks("")
        completion = nil
        utterance = nil
        speaking = false
        done?(success)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { self.finish(utterance, success: true) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { self.finish(utterance, success: false) }
    }
}
