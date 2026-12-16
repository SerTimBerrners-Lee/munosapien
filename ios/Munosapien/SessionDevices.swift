import AVFoundation
import Combine
import CoreLocation
import Foundation
import LiveKit
import Speech

@MainActor
final class Stream: ObservableObject {
    let camera = Camera()
    @Published var connected = false
    @Published var rendering = false
    @Published var remote: VideoTrack?
    @Published var error = ""
    private var room: Room?
    private var identity = UUID()

    func stop() {
        identity = UUID()
        camera.stop()
        connected = false
        rendering = false
        remote = nil
        if let room {
            self.room = nil
            Task { await room.disconnect() }
        }
    }

    func run(_ order: Order, store: Store) async {
        stop()
        error = ""
        let token = identity
        let live = Room()
        room = live
        do {
            let access: VideoAccess = try await store.api.post("/orders/\(order.id)/video")
            guard !Task.isCancelled, token == identity else { return }
            try await live.connect(url: access.url, token: access.token)
            try Task.checkCancellation()
            guard identity == token else {
                await live.disconnect()
                return
            }
            if !order.viewer {
                let track = await LocalVideoTrack.createBufferTrack(
                    name: "masked", source: .camera,
                    options: BufferCaptureOptions(fps: 24))
                guard let capturer = track.capturer as? BufferCapturer else { throw ClientError("Камера недоступна") }
                try await track.start()
                try await camera.start(device: store.cameraID, url: store.stream, publishTo: capturer)
                try Task.checkCancellation()
                guard identity == token else {
                    await live.disconnect()
                    return
                }
                _ = try await live.localParticipant.publish(videoTrack: track)
                if !order.live && order.readyAt == nil && identity == token { store.act("ready") }
            }
            while !Task.isCancelled && token == identity {
                if live.connectionState == .disconnected { throw ClientError("Эфир прерван") }
                if order.viewer {
                    let person = live.remoteParticipants.values.first { $0.identity?.stringValue == order.provider }
                    let next = person?.videoTracks.first(where: { $0.track != nil })?.track as? VideoTrack
                    if remote !== next {
                        remote = next
                        rendering = false
                    }
                    let active = live.connectionState == .connected && remote != nil && rendering
                    if connected != active { connected = active }
                } else {
                    guard camera.recent else { throw ClientError("Поток кадров остановлен") }
                    let active = live.connectionState == .connected
                    if connected != active { connected = active }
                }
                try await Task.sleep(for: .milliseconds(220))
            }
        } catch {
            if token == identity && !Task.isCancelled {
                self.error = (error as? ClientError)?.message ?? "Подключитесь к эфиру ещё раз"
            }
        }
        if token == identity { stop() } else { await live.disconnect() }
    }
}

final class Voice: NSObject, ObservableObject {
    @Published var hearing = false
    @Published var error = ""
    private let synthesizer = AVSpeechSynthesizer()
    private let engine = AVAudioEngine()
    private var task: SFSpeechRecognitionTask?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var setTap = false
    private var ticket = UUID()
    private var recognizer: SFSpeechRecognizer?

    func speak(_ text: String, language: String) {
        if hearing { return }
        silence()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: language)
        synthesizer.speak(utterance)
    }

    func silence() {
        synthesizer.stopSpeaking(at: .immediate)
    }

    func stop() {
        ticket = UUID()
        silence()
        engine.stop()
        if setTap {
            engine.inputNode.removeTap(onBus: 0)
            setTap = false
        }
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        if hearing { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        hearing = false
    }

    @MainActor
    func listen(_ language: String, send: @escaping (String) -> Void) {
        if hearing {
            stop()
            return
        }
        stop()
        let current = ticket
        error = ""
        hearing = true
        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            Task { @MainActor in
                guard let self, self.ticket == current else { return }
                guard status == .authorized, await AVAudioApplication.requestRecordPermission() else {
                    self.error = "Разрешите микрофон и распознавание речи"
                    self.stop()
                    return
                }
                if self.ticket != current { return }
                do {
                    guard let model = SFSpeechRecognizer(locale: Locale(identifier: language)), model.isAvailable
                    else { throw ClientError("Распознавание недоступно") }
                    self.recognizer = model
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker])
                    try session.setActive(true)
                    let audio = SFSpeechAudioBufferRecognitionRequest()
                    audio.shouldReportPartialResults = false
                    audio.requiresOnDeviceRecognition = model.supportsOnDeviceRecognition
                    self.request = audio
                    let mic = self.engine.inputNode
                    let format = mic.outputFormat(forBus: 0)
                    guard format.sampleRate > 0, format.channelCount > 0 else {
                        throw ClientError("Нет сигнала микрофона")
                    }
                    mic.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in audio.append(buffer) }
                    self.setTap = true
                    self.task = model.recognitionTask(with: audio) { [weak self] result, problem in
                        DispatchQueue.main.async {
                            guard let self, self.ticket == current else { return }
                            if let result, result.isFinal {
                                let value = result.bestTranscription.formattedString
                                self.stop()
                                if !value.isEmpty { send(value) }
                            } else if problem != nil {
                                self.error = "Повторите фразу"
                                self.stop()
                            }
                        }
                    }
                    self.engine.prepare()
                    try self.engine.start()
                    try? await Task.sleep(for: .seconds(9))
                    if self.ticket == current {
                        self.engine.stop()
                        audio.endAudio()
                    }
                    try? await Task.sleep(for: .seconds(4))
                    if self.ticket == current {
                        self.stop()
                        self.error = "Не удалось распознать речь"
                    }
                } catch {
                    self.error = "Голосовой ввод недоступен"
                    self.stop()
                }
            }
        }
    }
}

final class Position: NSObject, ObservableObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    @Published var enabled = false
    @Published var problem = ""
    private var receive: ((CLLocation) -> Void)?
    private var once = false
    private var previous = Date.distantPast
    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
    }

    func enable(once: Bool = false, receive: @escaping (CLLocation) -> Void) {
        problem = ""
        self.once = once
        self.receive = receive
        previous = .distantPast
        enabled = true
        check()
    }

    func stop() {
        enabled = false
        manager.stopUpdatingLocation()
        receive = nil
    }

    private func check() {
        guard enabled else { return }
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse: manager.startUpdatingLocation()
        default:
            problem = "Разрешите геолокацию в настройках"
            stop()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { check() }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard enabled, let location = locations.last, location.horizontalAccuracy >= 0,
            location.horizontalAccuracy <= 200,
            abs(location.timestamp.timeIntervalSinceNow) <= 15, Date().timeIntervalSince(previous) > 4
        else { return }
        previous = Date()
        receive?(location)
        if once { stop() }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .locationUnknown { return }
        problem = "Геопозиция недоступна"
        stop()
    }
}
