import AVFoundation
import Combine
import CoreImage
import Foundation
import LiveKit
import UIKit
import Vision

private struct Region {
    let box: CGRect
    let time: TimeInterval
}

struct Measurement {
    let width, height, frames, dropped: Int
    let seconds, latency: Double
    var fields: [String: Any] {
        [
            "width": width, "height": height, "frames": frames, "dropped": dropped, "seconds": seconds,
            "latency_ms": latency, "privacy": true,
        ]
    }
}

// Capture and detection are serial. Only the rendered, masked output can be published or saved.
final class Camera: NSObject, ObservableObject, AVCaptureVideoDataOutputSampleBufferDelegate, @unchecked Sendable {
    @Published private(set) var image: UIImage?
    @Published private(set) var error = ""
    @Published private(set) var last: TimeInterval = 0
    private let queue = DispatchQueue(label: "com.munosapien.privacy", qos: .userInitiated)
    private let context = CIContext(options: [.cacheIntermediates: false])
    private let session = AVCaptureSession()
    private var video = AVCaptureVideoDataOutput()
    private var player: AVPlayer?
    private var timer: DispatchSourceTimer?
    private var active = false
    private var masks: [Region] = []
    private var size = CGSize.zero
    private var frames = 0
    private var dropped = 0
    private var latency: TimeInterval = 0
    private var first: TimeInterval = 0
    private var pushed: TimeInterval = 0
    private var preview: TimeInterval = 0
    private var destination: BufferCapturer?
    private var outputPool: CVPixelBufferPool?

    static func devices() -> [String: String] {
        var result = ["rear": "Основная камера", "hls": "Сетевой поток HLS"]
        for camera in available() { result[camera.uniqueID] = camera.localizedName }
        return result
    }

    private static func available() -> [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(
            deviceTypes: [.builtInWideAngleCamera, .builtInUltraWideCamera, .builtInTelephotoCamera, .external],
            mediaType: .video, position: .unspecified
        ).devices
    }

    @MainActor var recent: Bool { last > 0 && ProcessInfo.processInfo.systemUptime - last < 1.6 && error.isEmpty }

    @MainActor
    func start(device: String, url: String, publishTo capturer: BufferCapturer? = nil) async throws {
        if device != "hls" {
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard allowed else { throw ClientError("Разрешите доступ к камере в настройках") }
        }
        try Task.checkCancellation()
        error = ""
        last = 0
        image = nil
        queue.async { [self] in
            stopOnQueue()
            destination = capturer
            frames = 0
            dropped = 0
            latency = 0
            first = 0
            pushed = 0
            preview = 0
            active = true
            do {
                if device == "hls" { try network(url) } else { try local(device) }
            } catch { fail() }
        }
        for _ in 0..<140 {
            try await Task.sleep(for: .milliseconds(100))
            if !error.isEmpty { throw ClientError(error) }
            if recent { return }
        }
        stop()
        throw ClientError("Нет сигнала с камеры")
    }

    private func local(_ id: String) throws {
        let selected =
            id == "rear"
            ? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
            : Self.available().first { $0.uniqueID == id }
        guard let device = selected else { throw ClientError("Камера недоступна") }
        let input = try AVCaptureDeviceInput(device: device)
        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.setSampleBufferDelegate(self, queue: queue)
        session.beginConfiguration()
        guard session.canAddInput(input) else {
            session.commitConfiguration()
            throw ClientError("Камера занята")
        }
        session.addInput(input)
        if id != "rear", session.canSetSessionPreset(.hd1920x1080) {
            session.sessionPreset = .hd1920x1080
        } else if session.canSetSessionPreset(.hd1280x720) {
            session.sessionPreset = .hd1280x720
        }
        guard session.canAddOutput(output) else {
            session.commitConfiguration()
            throw ClientError("Видео недоступно")
        }
        session.addOutput(output)
        if let connection = output.connection(with: .video), connection.isVideoRotationAngleSupported(90),
            device.position != .unspecified
        {
            connection.videoRotationAngle = 90
        }
        session.commitConfiguration()
        video = output
        session.startRunning()
    }

    private func network(_ text: String) throws {
        guard let url = URL(string: text), url.scheme == "https", url.host != nil else {
            throw ClientError("Нужен адрес потока HTTPS")
        }
        let item = AVPlayerItem(url: url)
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
        ])
        item.add(output)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        self.player = player
        let tick = DispatchSource.makeTimerSource(queue: queue)
        tick.schedule(deadline: .now(), repeating: .milliseconds(42))
        tick.setEventHandler { [weak self] in
            guard let self, self.active else { return }
            if item.status == .failed {
                self.fail()
                return
            }
            let time = output.itemTime(forHostTime: CACurrentMediaTime())
            if output.hasNewPixelBuffer(forItemTime: time),
                let frame = output.copyPixelBuffer(forItemTime: time, itemTimeForDisplay: nil)
            {
                autoreleasepool { self.protect(frame) }
            }
        }
        timer = tick
        tick.resume()
        player.play()
    }

    func captureOutput(
        _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection
    ) {
        guard active, output === video, let frame = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        autoreleasepool { protect(frame) }
    }

    func captureOutput(
        _ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection
    ) {
        if active && output === video { dropped += 1 }
    }

    private func protect(_ frame: CVPixelBuffer) {
        let start = ProcessInfo.processInfo.systemUptime
        let request = VNDetectFaceRectanglesRequest()
        do { try VNImageRequestHandler(cvPixelBuffer: frame, orientation: .up).perform([request]) } catch {
            fail()
            return
        }
        let input = CIImage(cvPixelBuffer: frame)
        let area = input.extent
        guard area.width > 0, area.height > 0, max(area.width, area.height) <= 4096, let results = request.results
        else {
            fail()
            return
        }
        let w = Int(area.width)
        let h = Int(area.height)
        if size != area.size {
            size = area.size
            masks.removeAll()
            let attributes: [CFString: Any] = [
                kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey: w, kCVPixelBufferHeightKey: h,
                kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
            ]
            guard CVPixelBufferPoolCreate(nil, nil, attributes as CFDictionary, &outputPool) == kCVReturnSuccess else {
                fail()
                return
            }
        }
        masks.removeAll { start - $0.time > 0.3 }
        for face in results {
            let rect = VNImageRectForNormalizedRect(face.boundingBox, w, h)
            let pad = max(12, max(rect.width, rect.height) * 0.46)
            let box = rect.insetBy(dx: -pad, dy: -pad).intersection(area)
            if !box.isEmpty { masks.append(Region(box: box, time: start)) }
        }
        var masked = input
        if !masks.isEmpty {
            let pixelSize = masks.reduce(CGFloat(36)) { max($0, max($1.box.width, $1.box.height) / 9) }
            let soft = input.clampedToExtent()
                .applyingFilter("CIPixellate", parameters: [kCIInputScaleKey: pixelSize])
                .applyingFilter("CIGaussianBlur", parameters: [kCIInputRadiusKey: pixelSize * 0.46])
            for mask in masks { masked = soft.cropped(to: mask.box).composited(over: masked) }
        }
        var protected: CVPixelBuffer?
        guard let outputPool, CVPixelBufferPoolCreatePixelBuffer(nil, outputPool, &protected) == kCVReturnSuccess,
            let protected
        else {
            fail()
            return
        }
        context.render(masked.cropped(to: area), to: protected)
        destination?.capture(protected)
        let now = ProcessInfo.processInfo.systemUptime
        if first == 0 { first = start }
        latency += now - start
        frames += 1
        pushed = now
        if now - preview >= 0.066 {
            preview = now
            guard let cg = context.createCGImage(CIImage(cvPixelBuffer: protected), from: area) else {
                fail()
                return
            }
            DispatchQueue.main.async { [weak self] in
                self?.image = UIImage(cgImage: cg)
                self?.last = now
            }
        }
    }

    @MainActor
    func jpeg() throws -> Data {
        guard recent, let image, let bytes = image.jpegData(compressionQuality: 0.72), bytes.count < 800_000 else {
            throw ClientError("Нет подходящего кадра")
        }
        return bytes
    }

    func measure() async throws -> Measurement {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { [self] in
                let time = ProcessInfo.processInfo.systemUptime
                guard active, frames > 0, time - pushed < 1 else {
                    continuation.resume(throwing: ClientError("Поток кадров остановился"))
                    return
                }
                continuation.resume(
                    returning: Measurement(
                        width: Int(size.width), height: Int(size.height),
                        frames: frames, dropped: min(dropped, frames), seconds: time - first,
                        latency: latency * 1000 / Double(frames)))
            }
        }
    }

    private func fail() {
        stopOnQueue()
        DispatchQueue.main.async { [weak self] in
            self?.image = nil
            self?.last = 0
            self?.error = "Не удалось безопасно обработать видео"
        }
    }

    func stop() {
        queue.async { [self] in
            stopOnQueue()
            DispatchQueue.main.async { [weak self] in
                self?.image = nil
                self?.last = 0
            }
        }
    }

    private func stopOnQueue() {
        active = false
        destination = nil
        timer?.cancel()
        timer = nil
        player?.pause()
        player = nil
        if session.isRunning { session.stopRunning() }
        video.setSampleBufferDelegate(nil, queue: nil)
        for input in session.inputs { session.removeInput(input) }
        for output in session.outputs { session.removeOutput(output) }
        masks.removeAll()
        outputPool = nil
        size = .zero
    }
}
